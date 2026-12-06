# ruff: noqa: E501
"""Generate standalone, direct-QuaPy Python programs from workflow graphs."""

from __future__ import annotations

import json
from typing import Any


def generate_quapy_script(name: str, graph: dict[str, Any], datasets: list[dict[str, Any]]) -> str:
    """Return a script that depends on QuaPy/scikit-learn, never QuaPy Lab."""
    payload = json.dumps(graph, separators=(",", ":"))
    requirements = json.dumps(datasets, separators=(",", ":"))
    return (
        _TEMPLATE.replace("__WORKFLOW_NAME__", repr(name))
        .replace("__WORKFLOW_JSON__", repr(payload))
        .replace("__DATASETS_JSON__", repr(requirements))
    )


_TEMPLATE = '''#!/usr/bin/env python3
"""Standalone QuaPy implementation exported from a QuaPy Lab workflow."""
from __future__ import annotations

import csv
import inspect
import json
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import quapy as qp
import quapy.method.aggregative as aggregative
from quapy.data.base import LabelledCollection
from quapy.model_selection import GridSearchQ
from quapy.protocol import APP, NPP
from sklearn.compose import ColumnTransformer
from sklearn.ensemble import RandomForestClassifier
from sklearn.impute import SimpleImputer
from sklearn.linear_model import LogisticRegression
from sklearn.model_selection import train_test_split
from sklearn.feature_extraction.text import CountVectorizer, TfidfVectorizer
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import (
    FunctionTransformer, MinMaxScaler, OneHotEncoder, OrdinalEncoder, RobustScaler, StandardScaler,
)

WORKFLOW_NAME = __WORKFLOW_NAME__
WORKFLOW = json.loads(__WORKFLOW_JSON__)
DATASETS = json.loads(__DATASETS_JSON__)
SEED = 0


def _dataset(node):
    version_id = node["config"]["dataset_version_id"]
    descriptor = next(item for item in DATASETS if item["version_id"] == version_id)
    source = descriptor.get("source", {})
    if source.get("provider") == "quapy":
        from quapy.data import datasets
        loaders = {
            "reviews": datasets.fetch_reviews,
            "twitter": datasets.fetch_twitter,
            "uci_binary": datasets.fetch_UCIBinaryDataset,
            "uci_multiclass": datasets.fetch_UCIMulticlassDataset,
        }
        data = loaders[source["loader"]](source["dataset"], **source.get("options", {}))
        return {
            "all": LabelledCollection.join(data.training, data.test),
            "train": data.training,
            "test": data.test,
        }
    path = Path(__file__).resolve().parent / descriptor["expected_path"]
    parse = source.get("parse") or {"delimiter": "\\t" if source.get("format") == "tsv" else ","}
    missing = set(parse.get("missing_values", [""]))
    decimal = parse.get("decimal", ".")
    with path.open(encoding=parse.get("encoding", "utf-8-sig"), newline="") as stream:
        raw = [row for row in csv.reader(stream, delimiter=parse.get("delimiter", ",")) if row]
    has_header = parse.get("has_header", True)
    header = [name.strip() for name in raw[0]] if has_header else [
        f"column_{i + 1}" for i in range(len(raw[0]))
    ]
    rows = [
        {key: (None if cell in missing else cell) for key, cell in zip(header, row)}
        for row in (raw[1:] if has_header else raw)
    ]
    config = node["config"]
    roles = {c["name"]: c.get("role") for c in descriptor.get("schema", {}).get("columns", [])}
    label = (
        config.get("label_column")
        or descriptor.get("label_column")
        or next((name for name, role in roles.items() if role == "label"), None)
    )

    def number(cell):
        if cell is None:
            return np.nan
        lowered = cell.strip().lower()
        if lowered in ("true", "yes", "t"):
            return 1.0
        if lowered in ("false", "no", "f"):
            return 0.0
        return float(cell.replace(decimal, ".") if decimal != "." else cell)

    representation = config.get("representation", "tabular")
    if representation == "text":
        text = config.get("text_column") or next(
            name for name, role in roles.items() if role == "text"
        )
        instances = np.asarray([row[text] or "" for row in rows], dtype=object)
    else:
        features = config.get("feature_columns") or [
            key for key in header if key != label and roles.get(key, "feature") in ("feature", "categorical")
        ]
        categorical = {key for key in features if roles.get(key) == "categorical"}
        instances = np.asarray(
            [
                [
                    ((row[key] or "(missing)").strip() if key in categorical else number(row[key]))
                    for key in features
                ]
                for row in rows
            ],
            dtype=object if categorical else float,
        )
    if not label:
        # Data without labels can only be preprocessed and given to predict_prevalence.
        return {"all": SimpleNamespace(instances=instances, labels=None, classes_=None)}
    labels = np.asarray([row[label] for row in rows])
    return {
        "all": LabelledCollection(instances, labels, classes=descriptor.get("classes") or None)
    }


def _split(collection, config):
    indices = np.arange(len(collection))
    train_size = config.get("train_proportion", 0.7)
    train, remainder = train_test_split(
        indices, train_size=train_size, random_state=SEED, stratify=collection.labels
    )
    validation_size = config.get("validation_proportion", 0)
    validation = np.asarray([], dtype=int)
    test = remainder
    if validation_size:
        fraction = validation_size / (1 - train_size)
        validation, test = train_test_split(
            remainder,
            train_size=fraction,
            random_state=SEED,
            stratify=collection.labels[remainder],
        )
    return {
        "train": collection.sampling_from_index(train),
        "validation": collection.sampling_from_index(validation) if len(validation) else None,
        "test": collection.sampling_from_index(test),
    }


def _classifier(kind, config):
    if kind == "logistic_regression":
        return LogisticRegression(
            max_iter=config.get("max_iter", 1000), C=config.get("c", 1.0),
            random_state=config.get("seed", SEED)
        )
    return RandomForestClassifier(
        n_estimators=config.get("n_estimators", 200),
        max_depth=config.get("max_depth"), random_state=config.get("seed", SEED), n_jobs=1
    )


def _vectorize(train, test, config):
    options = dict(
        min_df=config.get("min_df", 2),
        max_df=float(config.get("max_df", 1)),
        max_features=config.get("max_features"),
        ngram_range=(1, config.get("ngram_max", 1)),
        lowercase=config.get("lowercase", True),
        strip_accents=None if config.get("strip_accents", "none") == "none" else "unicode",
        stop_words=None if config.get("stop_words", "none") == "none" else "english",
    )
    weighting = config.get("weighting", "tfidf")
    if weighting == "tfidf":
        vectorizer = TfidfVectorizer(**options)
    else:
        vectorizer = CountVectorizer(binary=weighting == "binary", **options)
    matrix_train = vectorizer.fit_transform(train.instances)
    matrix_test = vectorizer.transform(test.instances)
    return (
        LabelledCollection(matrix_train, train.labels, classes=train.classes_),
        LabelledCollection(matrix_test, test.labels, classes=test.classes_),
        vectorizer,
    )


def _encode(train, test, config):
    categorical = [i for i in range(train.instances.shape[1]) if isinstance(train.instances[0, i], str)]
    numeric = [i for i in range(train.instances.shape[1]) if i not in categorical]
    if config.get("encoding", "onehot") == "onehot":
        encoder = OneHotEncoder(
            handle_unknown="infrequent_if_exist",
            min_frequency=config.get("min_frequency", 1),
            sparse_output=False,
        )
    else:
        encoder = OrdinalEncoder(handle_unknown="use_encoded_value", unknown_value=-1)
    transformer = ColumnTransformer(
        [("categorical", encoder, categorical), ("numeric", FunctionTransformer(_floats), numeric)]
    )
    return (
        LabelledCollection(transformer.fit_transform(train.instances), train.labels, classes=train.classes_),
        LabelledCollection(transformer.transform(test.instances), test.labels, classes=test.classes_),
        transformer,
    )


def _floats(values):
    return values.astype(float)


def _preprocess(train, test, config):
    steps = []
    imputation = config.get("imputation", "none")
    scaling = config.get("scaling", "standard")
    if imputation != "none":
        steps.append(("imputer", SimpleImputer(strategy=imputation)))
    scalers = {"standard": StandardScaler(), "minmax": MinMaxScaler(), "robust": RobustScaler()}
    if scaling != "none":
        steps.append(("scaler", scalers[scaling]))
    transformer = Pipeline(steps) if steps else None
    if transformer is None:
        return train, test, None
    return (
        LabelledCollection(transformer.fit_transform(train.instances), train.labels, classes=train.classes_),
        LabelledCollection(transformer.transform(test.instances), test.labels, classes=test.classes_),
        transformer,
    )


def _quantifier(method, classifier, config):
    names = {"acc": "ACC", "pcc": "PCC", "pacc": "PACC", "emq": "EMQ", "hdy": "HDy", "dmy": "DMy"}
    defaults = {
        "acc": {"fit_classifier": True, "n_jobs": 1, "val_split": 5, "solver": "minimize", "method": "inversion", "norm": "clip"},
        "pcc": {"fit_classifier": True, "val_split": None},
        "pacc": {"fit_classifier": True, "n_jobs": 1, "val_split": 5, "solver": "minimize", "method": "inversion", "norm": "clip"},
        "emq": {"fit_classifier": True, "n_jobs": 1, "val_split": None, "exact_train_prev": True, "calib": "none", "on_calib_error": "raise"},
        "hdy": {"fit_classifier": True, "val_split": 5},
        "dmy": {"fit_classifier": True, "n_jobs": 1, "val_split": 5, "nbins": 8, "divergence": "HD", "cdf": False, "search": "optim_minimize"},
    }
    cls = getattr(aggregative, names[method])
    options = {**defaults[method], **config}
    accepted = inspect.signature(cls).parameters
    return cls(classifier, **{key: value for key, value in options.items() if key in accepted})


def _protocol(kind, collection, config):
    options = dict(config)
    options.pop("return_type", None)
    seed = options.pop("seed", SEED)
    if options.get("sample_size") is None:
        options["sample_size"] = len(collection)
    return (APP if kind == "app" else NPP)(collection, random_state=seed, **options)


def _fit(model, collection, method):
    labels = collection.labels
    if method == "hdy":
        indices = {label: index for index, label in enumerate(collection.classes_)}
        labels = np.asarray([indices[label] for label in labels])
    if len(inspect.signature(model.fit).parameters) >= 2:
        model.fit(collection.instances, labels)
    else:
        model.fit(collection)
    return model


def _inputs(node_id, values):
    incoming = [edge for edge in WORKFLOW["edges"] if edge["target"] == node_id]
    return {edge["target_port"]: values[(edge["source"], edge["source_port"])] for edge in incoming}


def _order():
    pending = {node["id"]: node for node in WORKFLOW["nodes"]}
    completed = set()
    while pending:
        ready = next((node for node in pending.values() if all(
            edge["source"] in completed for edge in WORKFLOW["edges"] if edge["target"] == node["id"]
        )), None)
        if ready is None:
            raise ValueError("Workflow graph contains a cycle.")
        yield ready
        completed.add(ready["id"])
        del pending[ready["id"]]


def run():
    values = {}
    results = {}
    for node in _order():
        node_id, kind, config = node["id"], node["type"], node.get("config", {})
        inputs = _inputs(node_id, values)
        if kind == "dataset":
            outputs = _dataset(node)
        elif kind == "split":
            outputs = _split(inputs["dataset"], config)
        elif kind in {"logistic_regression", "random_forest"}:
            outputs = {"classifier": _classifier(kind, config)}
        elif kind == "text_vectorizer":
            train, test, transformer = _vectorize(inputs["train"], inputs["test"], config)
            outputs = {"train": train, "test": test, "preprocessor": transformer}
        elif kind == "categorical_encoder":
            train, test, transformer = _encode(inputs["train"], inputs["test"], config)
            outputs = {"train": train, "test": test, "preprocessor": transformer}
        elif kind == "preprocessing":
            train, test, transformer = _preprocess(inputs["train"], inputs["test"], config)
            outputs = {"train": train, "test": test, "preprocessor": transformer}
        elif kind in {"acc", "pcc", "pacc", "emq", "hdy", "dmy"}:
            outputs = {"quantifier": (kind, inputs["classifier"], config)}
        elif kind == "apply_preprocessor":
            collection = inputs["collection"]
            transformed = inputs["preprocessor"].transform(collection.instances)
            outputs = {
                "collection": SimpleNamespace(instances=transformed, labels=None, classes_=None)
                if collection.labels is None
                else LabelledCollection(transformed, collection.labels, classes=collection.classes_)
            }
        elif kind == "predict_prevalence":
            instances = inputs["collection"].instances
            if "preprocessor" in inputs:
                instances = inputs["preprocessor"].transform(instances)
            estimated = inputs["quantifier"].quantify(instances)
            classes = [str(item) for item in inputs["quantifier"].classes_]
            outputs = {}
            results[node_id] = {
                "classes": classes,
                "estimated_prevalence": dict(zip(classes, [float(v) for v in estimated])),
                "instances": int(instances.shape[0]),
            }
        elif kind == "save_model":
            # Saved models live in the Lab's library; the script just keeps its own results.
            outputs = {}
        elif kind == "load_model":
            raise ValueError(
                "This workflow loads a saved model from the Lab's library, which a standalone "
                "script cannot reach; export the workflow that trains the model instead."
            )
        elif kind == "fit_quantifier":
            method, classifier, options = inputs["quantifier"]
            model = _fit(_quantifier(method, classifier, options), inputs["train"], method)
            outputs = {"quantifier": model}
        elif kind in {"app", "npp"}:
            outputs = {"protocol": _protocol(kind, inputs["collection"], config)}
        elif kind == "evaluation":
            actual = inputs["test"].prevalence()
            estimated = inputs["quantifier"].quantify(inputs["test"].instances)
            outputs = {"report": {"true_prevalence": actual.tolist(), "estimated_prevalence": estimated.tolist(), "mae": float(qp.error.ae(actual, estimated))}}
        elif kind == "protocol_evaluation":
            samples = []
            for instances, actual in inputs["protocol"]():
                estimated = inputs["quantifier"].quantify(instances)
                samples.append({"true_prevalence": np.asarray(actual).tolist(), "estimated_prevalence": np.asarray(estimated).tolist(), "ae": float(qp.error.ae(actual, estimated))})
            outputs = {"report": {"samples": samples, "mae": float(np.mean([item["ae"] for item in samples]))}}
        elif kind == "model_selection":
            method, classifier, options = inputs["quantifier"]
            model = _quantifier(method, classifier, options)
            parameter = "classifier__C" if isinstance(classifier, LogisticRegression) else "classifier__n_estimators"
            search = GridSearchQ(model, {parameter: config.get("classifier_values", [0.1, 1.0, 10.0])}, inputs["validation_protocol"], error=config.get("error", "mae"), refit=config.get("refit", True), timeout=config.get("timeout", -1), n_jobs=1, raise_errors=config.get("raise_errors", False), verbose=config.get("verbose", False))
            search.fit(inputs["train"])
            outputs = {"quantifier": search.best_model_}
        elif kind == "report":
            outputs = {}
            results[node_id] = inputs["evaluation"]
        elif kind == "evaluation_comparison":
            compared = [value for key, value in inputs.items() if key.startswith("evaluation_")]
            outputs = {"comparison": compared, "report": compared}
            results[node_id] = compared
        else:
            raise ValueError(f"Unsupported exported node type: {kind}")
        for port, value in outputs.items():
            values[(node_id, port)] = value
        if kind in {"evaluation", "protocol_evaluation", "model_selection"}:
            results[node_id] = next(iter(outputs.values()))
    return results


if __name__ == "__main__":
    print(json.dumps(run(), indent=2))
'''
