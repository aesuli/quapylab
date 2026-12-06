"""A ready-made demo project: real QuaPy datasets and five worked example workflows."""

from __future__ import annotations

from typing import Any

from sqlalchemy.orm import Session

from quapylab.domain.actor import ActorContext
from quapylab.nodes.registry import NodeRegistry
from quapylab.persistence.models import Project
from quapylab.services.datasets import DatasetService
from quapylab.services.graph_validation import check_required_settings, validate_workflow
from quapylab.services.projects import ProjectService
from quapylab.workflow.schemas import WorkflowSpec

DEMO_DESCRIPTION = (
    "Five worked examples on public QuaPy datasets: sentiment quantification of Harry Potter "
    "reviews (text), breast-cancer data with a sampling protocol (tabular), GridSearchQ model "
    "selection, a comparison of four quantifiers on one dataset, and a method comparison "
    "across two datasets. Open a workflow, press Save & run, and explore the results in the "
    "run panel."
)

# The datasets the workflows use: (key, QuaPy source, dataset name, import options).
DEMO_DATASETS: tuple[tuple[str, str, str, dict[str, Any]], ...] = (
    ("hp", "reviews", "hp", {"tfidf": False}),
    ("wdbc", "uci_binary", "wdbc", {"test_split": 0.3}),
    ("spambase", "uci_binary", "spambase", {"test_split": 0.3}),
)


# Node cards are about 230 x 150 on the canvas; leave a clear gutter for connectors.
COLUMN_WIDTH = 310
ROW_HEIGHT = 190


def _node(
    name: str, kind: str, column: int, row: float, config: dict[str, Any] | None = None
) -> dict[str, Any]:
    return {
        "id": name,
        "type": kind,
        "version": 1,
        "config": config or {},
        "position": {"x": 40 + column * COLUMN_WIDTH, "y": 40 + row * ROW_HEIGHT},
    }


def _edge(source: str, source_port: str, target: str, target_port: str) -> dict[str, str]:
    return {
        "id": f"{source}-{source_port}--{target}-{target_port}",
        "source": source,
        "source_port": source_port,
        "target": target,
        "target_port": target_port,
    }


def _dataset(name: str, versions: dict[str, str], key: str, row: float) -> dict[str, Any]:
    representation = "text" if key == "hp" else "precomputed_matrix"
    return _node(
        name,
        "dataset",
        0,
        row,
        {"dataset_version_id": versions[key], "representation": representation},
    )


def _graph(nodes: list[dict[str, Any]], edges: list[dict[str, str]]) -> dict[str, Any]:
    return {"schema_version": 1, "nodes": nodes, "edges": edges}


def text_workflow(versions: dict[str, str]) -> dict[str, Any]:
    """Sentiment prevalence on raw review text: vectorize, fit PACC, evaluate on the test set."""
    nodes = [
        _dataset("reviews", versions, "hp", 1),
        _node("vectorizer", "text_vectorizer", 1, 0, {"min_df": 5, "weighting": "tfidf"}),
        _node("classifier", "logistic_regression", 1, 2, {"max_iter": 1000}),
        _node("pacc", "pacc", 2, 2),
        _node("fit", "fit_quantifier", 3, 1),
        _node("evaluation", "evaluation", 4, 1),
        _node("report", "report", 5, 1),
    ]
    edges = [
        _edge("reviews", "train", "vectorizer", "train"),
        _edge("reviews", "test", "vectorizer", "test"),
        _edge("classifier", "classifier", "pacc", "classifier"),
        _edge("pacc", "quantifier", "fit", "quantifier"),
        _edge("vectorizer", "train", "fit", "train"),
        _edge("fit", "quantifier", "evaluation", "quantifier"),
        _edge("vectorizer", "test", "evaluation", "test"),
        _edge("evaluation", "report", "report", "evaluation"),
    ]
    return _graph(nodes, edges)


def tabular_workflow(versions: dict[str, str]) -> dict[str, Any]:
    """Numeric features: standardize, fit EMQ on a random forest, evaluate with APP samples."""
    nodes = [
        _dataset("cancer", versions, "wdbc", 1),
        _node("standardize", "preprocessing", 1, 0, {"scaling": "standard"}),
        _node("forest", "random_forest", 1, 2, {"n_estimators": 100}),
        _node("emq", "emq", 2, 2),
        _node("fit", "fit_quantifier", 3, 1),
        _node("app", "app", 3, 0, {"sample_size": 100, "n_prevalences": 11, "repeats": 5}),
        _node("evaluation", "protocol_evaluation", 4, 1),
        _node("report", "report", 5, 1),
    ]
    edges = [
        _edge("cancer", "train", "standardize", "train"),
        _edge("cancer", "test", "standardize", "test"),
        _edge("forest", "classifier", "emq", "classifier"),
        _edge("emq", "quantifier", "fit", "quantifier"),
        _edge("standardize", "train", "fit", "train"),
        _edge("standardize", "test", "app", "collection"),
        _edge("app", "protocol", "evaluation", "protocol"),
        _edge("fit", "quantifier", "evaluation", "quantifier"),
        _edge("evaluation", "report", "report", "evaluation"),
    ]
    return _graph(nodes, edges)


def model_selection_workflow(versions: dict[str, str]) -> dict[str, Any]:
    """Tune the classifier's regularization with GridSearchQ, then evaluate and keep the model.

    The validation partition must be preprocessed exactly like the training data, so it goes
    through Apply preprocessor with the preprocessor fitted on the training partition only.
    """
    nodes = [
        _dataset("spam", versions, "spambase", 1.5),
        _node("split", "split", 1, 1.5, {"train_proportion": 0.5, "validation_proportion": 0.25}),
        _node("standardize", "preprocessing", 2, 0.5, {"scaling": "standard"}),
        _node("validation", "apply_preprocessor", 2, 2.5),
        _node("app", "app", 3, 2.5, {"sample_size": 100, "n_prevalences": 11, "repeats": 3}),
        _node("classifier", "logistic_regression", 3, 0, {"max_iter": 1000}),
        _node("pacc", "pacc", 4, 0),
        _node(
            "tuning",
            "model_selection",
            4,
            1.5,
            {"classifier_values": [0.01, 0.1, 1, 10, 100], "error": "mae", "refit": True},
        ),
        _node("evaluation", "evaluation", 5, 0.5),
        _node("report", "report", 6, 0.5),
        _node("save", "save_model", 5, 2.5, {"name": "Demo: spambase PACC (tuned)"}),
    ]
    edges = [
        _edge("spam", "all", "split", "dataset"),
        _edge("split", "train", "standardize", "train"),
        _edge("split", "test", "standardize", "test"),
        _edge("standardize", "preprocessor", "validation", "preprocessor"),
        _edge("split", "validation", "validation", "collection"),
        _edge("validation", "collection", "app", "collection"),
        _edge("classifier", "classifier", "pacc", "classifier"),
        _edge("pacc", "quantifier", "tuning", "quantifier"),
        _edge("standardize", "train", "tuning", "train"),
        _edge("app", "protocol", "tuning", "validation_protocol"),
        _edge("tuning", "quantifier", "evaluation", "quantifier"),
        _edge("standardize", "test", "evaluation", "test"),
        _edge("evaluation", "report", "report", "evaluation"),
        _edge("tuning", "quantifier", "save", "quantifier"),
        _edge("standardize", "preprocessor", "save", "preprocessor_1"),
    ]
    return _graph(nodes, edges)


def comparison_workflow(versions: dict[str, str]) -> dict[str, Any]:
    """Four quantifiers on one classifier, scored on the very same APP samples."""
    methods = ("acc", "pacc", "emq", "hdy")
    nodes = [
        _dataset("spam", versions, "spambase", 1.5),
        _node("standardize", "preprocessing", 1, 1.5, {"scaling": "standard"}),
        _node("classifier", "logistic_regression", 2, 0, {"max_iter": 1000}),
        _node("app", "app", 2, 3.5, {"sample_size": 100, "n_prevalences": 11, "repeats": 5}),
        _node("comparison", "evaluation_comparison", 6, 1.5),
    ]
    edges = [
        _edge("spam", "train", "standardize", "train"),
        _edge("spam", "test", "standardize", "test"),
        _edge("standardize", "test", "app", "collection"),
    ]
    for index, method in enumerate(methods):
        row = index + 0.5
        nodes += [
            _node(method, method, 3, row),
            _node(f"fit_{method}", "fit_quantifier", 4, row),
            _node(f"eval_{method}", "protocol_evaluation", 5, row),
        ]
        edges += [
            _edge("classifier", "classifier", method, "classifier"),
            _edge(method, "quantifier", f"fit_{method}", "quantifier"),
            _edge("standardize", "train", f"fit_{method}", "train"),
            _edge(f"fit_{method}", "quantifier", f"eval_{method}", "quantifier"),
            _edge("app", "protocol", f"eval_{method}", "protocol"),
            _edge(f"eval_{method}", "report", "comparison", f"evaluation_{index + 1}"),
        ]
    return _graph(nodes, edges)


def method_comparison_workflow(versions: dict[str, str]) -> dict[str, Any]:
    """Three quantifiers fitted and scored on two datasets by one Method comparison node."""
    methods = ("acc", "pacc", "emq")
    datasets = (("cancer", "wdbc", 0), ("spam", "spambase", 3))
    nodes = [
        _node("classifier", "logistic_regression", 1, 1.5, {"max_iter": 1000}),
        _node(
            "compare",
            "method_comparison",
            4,
            1.5,
            {
                "datasets": len(datasets),
                "methods": len(methods),
                "protocol": "app",
                "sample_size": 100,
                "n_prevalences": 11,
                "repeats": 5,
            },
        ),
    ]
    edges: list[dict[str, str]] = []
    for number, (name, key, row) in enumerate(datasets, start=1):
        scaled = f"{name}_scaled"
        nodes += [
            _dataset(name, versions, key, row),
            _node(scaled, "preprocessing", 1, row, {"scaling": "standard"}),
        ]
        edges += [
            _edge(name, "train", scaled, "train"),
            _edge(name, "test", scaled, "test"),
            _edge(scaled, "train", "compare", f"train_{number}"),
            _edge(scaled, "test", "compare", f"test_{number}"),
        ]
    for number, method in enumerate(methods, start=1):
        nodes.append(_node(method, method, 2, number - 0.5))
        edges += [
            _edge("classifier", "classifier", method, "classifier"),
            _edge(method, "quantifier", "compare", f"method_{number}"),
        ]
    return _graph(nodes, edges)


DEMO_WORKFLOWS = (
    ("1 · Text quantification (Harry Potter reviews)", text_workflow),
    ("2 · Tabular quantification with a sampling protocol (breast cancer)", tabular_workflow),
    ("3 · Model selection with GridSearchQ (spambase)", model_selection_workflow),
    ("4 · Comparing four quantifiers (spambase)", comparison_workflow),
    (
        "5 · Comparing methods across datasets (breast cancer and spambase)",
        method_comparison_workflow,
    ),
)


class DemoService:
    def __init__(self, datasets: DatasetService, registry: NodeRegistry) -> None:
        self._datasets = datasets
        self._registry = registry
        self._projects = ProjectService()

    def create(self, session: Session, *, actor: ActorContext, group_id: str) -> Project:
        existing = {
            item.name
            for item in self._projects.list_projects(session, actor=actor, group_id=group_id)
        }
        name = "QuaPy Lab demo"
        suffix = 2
        while name in existing:
            name = f"QuaPy Lab demo ({suffix})"
            suffix += 1
        project = self._projects.create_project(
            session, actor=actor, group_id=group_id, name=name, description=DEMO_DESCRIPTION
        )
        session.flush()
        versions: dict[str, str] = {}
        for key, source, dataset_name, options in DEMO_DATASETS:
            try:
                version = self._datasets.ingest_quapy(
                    session,
                    actor=actor,
                    project_id=project.id,
                    source_id=source,
                    dataset_name=dataset_name,
                    options=options,
                )
            except ValueError:
                raise
            except Exception as error:  # downloads can fail in many ways
                raise ValueError(
                    f"Could not fetch the QuaPy dataset {dataset_name!r} for the demo "
                    f"({type(error).__name__}); check the internet connection and try again."
                ) from error
            versions[key] = version.id
        for title, build in DEMO_WORKFLOWS:
            graph = build(versions)
            spec = WorkflowSpec.model_validate(graph)
            compilation = validate_workflow(spec, self._registry)
            check_required_settings(spec, self._registry)
            assert compilation.topological_order
            self._projects.create_workflow(
                session, actor=actor, project_id=project.id, name=title, graph=graph
            )
        return project
