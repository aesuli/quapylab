import importlib.util
import json
import time
import zipfile
from io import BytesIO
from pathlib import Path
from typing import Any

from quapylab.app import create_app
from quapylab.domain.actor import desktop_actor
from quapylab.execution.backends import ProcessRunBackend
from tests.test_categorical_encoder import churn_csv
from tests.test_text_vectorizer import edge


def node(name: str, kind: str, config: dict[str, Any] | None = None) -> dict[str, Any]:
    return {"id": name, "type": kind, "version": 1, "config": config or {}}


class Lab:
    """One project with one dataset, able to save workflows and run them to completion."""

    def __init__(self, tmp_path: Path) -> None:
        self.database_url = f"sqlite+pysqlite:///{tmp_path / 'lab.sqlite3'}"
        self.artifact_root = tmp_path / "artifacts"
        application = create_app(
            {
                "TESTING": True,
                "QUAPYLAB_DATABASE_URL": self.database_url,
                "QUAPYLAB_ARTIFACT_ROOT": self.artifact_root,
            }
        )
        self.client = application.test_client()
        group_id = str(desktop_actor().group_id)
        self.project_id = self.client.post(
            f"/api/v1/groups/{group_id}/projects", json={"name": "Lib"}
        ).get_json()["id"]
        version = self.client.post(
            f"/api/v1/projects/{self.project_id}/datasets",
            data={"name": "churn", "file": (BytesIO(churn_csv()), "churn.csv")},
        ).get_json()
        self.dataset = node("dataset", "dataset", {"dataset_version_id": version["id"]})

    def add_dataset(
        self, content: bytes, filename: str, node_id: str = "dataset", roles: dict | None = None
    ) -> dict:
        form: dict[str, Any] = {"name": filename, "file": (BytesIO(content), filename)}
        if roles is not None:
            form["column_roles"] = json.dumps(roles)
        version = self.client.post(
            f"/api/v1/projects/{self.project_id}/datasets", data=form
        ).get_json()
        assert "id" in version, version
        return node(node_id, "dataset", {"dataset_version_id": version["id"]})

    def validate(self, nodes: list[dict], edges: list[dict], dataset: dict | None = None) -> Any:
        graph = {"schema_version": 1, "nodes": [dataset or self.dataset, *nodes], "edges": edges}
        return self.client.post("/api/v1/workflows/validate", json=graph)

    def run(
        self, nodes: list[dict], edges: list[dict], dataset: dict | None = None
    ) -> tuple[str, list[dict[str, Any]]]:
        graph = {"schema_version": 1, "nodes": [dataset or self.dataset, *nodes], "edges": edges}
        created = self.client.post(
            f"/api/v1/projects/{self.project_id}/workflows", json={"name": "w", "graph": graph}
        )
        assert created.status_code == 201, created.get_json()
        started = self.client.post(
            f"/api/v1/projects/{self.project_id}/runs",
            json={"workflow_revision_id": created.get_json()["draft_revision_id"], "seed": 3},
        )
        assert started.status_code == 202, started.get_json()
        run_id = started.get_json()["id"]
        backend = ProcessRunBackend(self.database_url, self.artifact_root)
        try:
            backend.submit(run_id)
            deadline = time.monotonic() + 90
            status = "queued"
            while time.monotonic() < deadline:
                status = self.client.get(f"/api/v1/runs/{run_id}").get_json()["status"]
                if status not in {"queued", "preparing", "running", "cancelling"}:
                    break
                time.sleep(0.05)
        finally:
            backend.close()
        return status, self.client.get(f"/api/v1/runs/{run_id}/nodes").get_json()["items"]

    def models(self) -> list[dict[str, Any]]:
        return self.client.get(f"/api/v1/projects/{self.project_id}/models").get_json()["items"]

    def result(self, nodes: list[dict[str, Any]], node_id: str = "evaluation") -> dict[str, Any]:
        artifact_id = next(n for n in nodes if n["node_id"] == node_id)["output_artifact_ids"][0]
        return json.loads(self.client.get(f"/api/v1/artifacts/{artifact_id}/download").data)


COMMON = [
    node("split", "split"),
    node("classifier", "logistic_regression"),
    node("acc", "acc"),
    node("fit", "fit_quantifier"),
    node("encoder", "categorical_encoder"),
    node("evaluation", "evaluation"),
]
COMMON_EDGES = [
    edge("d-s", "dataset", "all", "split", "dataset"),
    edge("s-e", "split", "train", "encoder", "train"),
    edge("s-et", "split", "test", "encoder", "test"),
    edge("c-a", "classifier", "classifier", "acc", "classifier"),
    edge("a-f", "acc", "quantifier", "fit", "quantifier"),
    edge("e-f", "encoder", "train", "fit", "train"),
    edge("f-v", "fit", "quantifier", "evaluation", "quantifier"),
    edge("e-v", "encoder", "test", "evaluation", "test"),
]


def training_workflow(name: str = "Churn ACC") -> tuple[list[dict], list[dict]]:
    return (
        [*COMMON, node("save", "save_model", {"name": name})],
        [
            *COMMON_EDGES,
            edge("f-sv", "fit", "quantifier", "save", "quantifier"),
            edge("e-sv", "encoder", "preprocessor", "save", "preprocessor_1"),
        ],
    )


def baseline_workflow(model_id: str, *, apply_preprocessor: bool = True):
    nodes = [
        node("split", "split"),
        node("load", "load_model", {"model_id": model_id}),
        node("evaluation", "evaluation"),
    ]
    edges = [
        edge("d-s", "dataset", "all", "split", "dataset"),
        edge("l-v", "load", "quantifier", "evaluation", "quantifier"),
    ]
    if apply_preprocessor:
        nodes.append(node("apply", "apply_preprocessor"))
        edges += [
            edge("l-a", "load", "preprocessor", "apply", "preprocessor"),
            edge("s-a", "split", "test", "apply", "collection"),
            edge("a-v", "apply", "collection", "evaluation", "test"),
        ]
    else:
        edges.append(edge("s-v", "split", "test", "evaluation", "test"))
    return nodes, edges


def test_a_saved_model_is_reused_as_a_baseline_with_identical_predictions(tmp_path: Path) -> None:
    lab = Lab(tmp_path)
    status, nodes = lab.run(*training_workflow())
    assert status == "succeeded", nodes

    [saved] = lab.models()
    assert (saved["name"], saved["version"]) == ("Churn ACC", 1)
    manifest = saved["manifest"]
    assert manifest["method"] == "acc"
    assert manifest["preprocessors"] == ["categorical_encoder"]
    assert manifest["classes"] == ["no_c", "yes_c"]
    assert manifest["datasets"][0]["dataset"] == "churn"
    assert {c["name"]: c["role"] for c in manifest["datasets"][0]["columns"]}[
        "plan"
    ] == "categorical"
    assert manifest["libraries"]["scikit-learn"]
    assert next(n for n in nodes if n["node_id"] == "save")["output_artifact_ids"] == [
        saved["artifact_id"]
    ]

    status, baseline_nodes = lab.run(*baseline_workflow(saved["id"]))
    assert status == "succeeded", baseline_nodes
    loaded = next(n for n in baseline_nodes if n["node_id"] == "load")
    assert any("Loaded model 'Churn ACC' version 1" in log["message"] for log in loaded["logs"])
    # Same split, same fitted preprocessing and quantifier: identical estimates.
    assert (
        lab.result(baseline_nodes)["estimated_prevalence"]
        == lab.result(nodes)["estimated_prevalence"]
    )


def test_saving_under_a_name_again_creates_a_new_version(tmp_path: Path) -> None:
    lab = Lab(tmp_path)
    first_nodes, first_edges = training_workflow()
    assert lab.run(first_nodes, first_edges)[0] == "succeeded"
    # A different quantifier method gives different bytes, hence a new version.
    changed = [dict(item, type="pacc") if item["id"] == "acc" else item for item in first_nodes]
    assert lab.run(changed, first_edges)[0] == "succeeded"
    assert [(m["name"], m["version"]) for m in lab.models()] == [
        ("Churn ACC", 2),
        ("Churn ACC", 1),
    ]


def test_graph_validation_guides_the_use_of_loaded_models(tmp_path: Path) -> None:
    lab = Lab(tmp_path)
    assert lab.run(*training_workflow())[0] == "succeeded"
    model_id = lab.models()[0]["id"]

    assert lab.validate(*baseline_workflow(model_id)).status_code == 200
    # Raw (categorical) test data must go through the model's preprocessor first.
    missing = lab.validate(*baseline_workflow(model_id, apply_preprocessor=False))
    assert missing.status_code == 422
    assert "Apply preprocessor" in missing.get_json()["error"]["message"]
    # An unselected model is reported when validating, not only when running.
    nodes, edges = baseline_workflow("")
    unselected = lab.validate(nodes, edges)
    assert unselected.status_code == 422
    assert unselected.get_json()["error"]["code"] == "missing_required_setting"
    # A preprocessor fitted on categorical data cannot be applied to a numeric collection.
    wrong = [
        node("encoder", "categorical_encoder"),
        node("apply", "apply_preprocessor"),
        node("scaler", "preprocessing"),
        node("split", "split"),
    ]
    wrong_edges = [
        edge("d-s", "dataset", "all", "split", "dataset"),
        edge("s-1", "split", "train", "encoder", "train"),
        edge("s-2", "split", "test", "encoder", "test"),
        edge("s-3", "encoder", "train", "scaler", "train"),
        edge("s-4", "encoder", "test", "scaler", "test"),
        edge("e-p", "encoder", "preprocessor", "apply", "preprocessor"),
        edge("sc-a", "scaler", "train", "apply", "collection"),
    ]
    response = lab.validate(wrong, wrong_edges)
    assert response.status_code == 422
    assert "was fitted on categorical columns" in response.get_json()["error"]["message"]


def test_deleted_models_leave_the_library_and_cannot_be_loaded(tmp_path: Path) -> None:
    lab = Lab(tmp_path)
    assert lab.run(*training_workflow())[0] == "succeeded"
    model = lab.models()[0]
    assert lab.client.get(f"/api/v1/models/{model['id']}").status_code == 200

    assert lab.client.delete(f"/api/v1/models/{model['id']}").status_code == 204
    assert lab.models() == []
    assert lab.client.get(f"/api/v1/models/{model['id']}").status_code == 404

    status, nodes = lab.run(*baseline_workflow(model["id"]))
    assert status == "failed"
    failed = next(n for n in nodes if n["state"] == "failed")
    assert "no longer exists" in failed["error"]["message"]


def _exported_module(lab: Lab, tmp_path: Path, nodes: list, edges: list, label: str) -> Any:
    graph = {"schema_version": 1, "nodes": [lab.dataset, *nodes], "edges": edges}
    workflow = lab.client.post(
        f"/api/v1/projects/{lab.project_id}/workflows", json={"name": label, "graph": graph}
    ).get_json()
    bundle = lab.client.get(
        f"/api/v1/workflows/{workflow['id']}/export/quapy-python?include_datasets=true"
    )
    assert bundle.status_code == 200
    archive = tmp_path / f"{label}.zip"
    archive.write_bytes(bundle.data)
    zipfile.ZipFile(archive).extractall(tmp_path / label)
    script = next((tmp_path / label).glob("*.py"))
    spec = importlib.util.spec_from_file_location(label, script)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_standalone_export_runs_training_with_preprocessors_but_refuses_loaded_models(
    tmp_path: Path,
) -> None:
    lab = Lab(tmp_path)
    training = _exported_module(lab, tmp_path, *training_workflow(), "training")
    results = training.run()
    assert len(results["evaluation"]["estimated_prevalence"]) == 2

    assert lab.run(*training_workflow())[0] == "succeeded"
    baseline = _exported_module(
        lab, tmp_path, *baseline_workflow(lab.models()[0]["id"]), "baseline"
    )
    try:
        baseline.run()
    except ValueError as error:
        assert "loads a saved model" in str(error)
    else:
        raise AssertionError("loading a library model must not work in a standalone script")
