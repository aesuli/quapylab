import importlib.util
import time
import zipfile
from io import BytesIO
from pathlib import Path
from typing import Any

import pytest

from quapylab.app import create_app
from quapylab.domain.actor import desktop_actor
from quapylab.execution.backends import ProcessRunBackend

POSITIVE = "wonderful excellent delightful superb fantastic"
NEGATIVE = "terrible awful dreadful horrible disappointing"


def reviews_csv() -> bytes:
    lines = ["review,sentiment"]
    for index in range(30):
        good, bad = POSITIVE.split()[index % 5], NEGATIVE.split()[index % 5]
        lines.append(f"this product is {good} and I love it number {index},pos")
        lines.append(f"this product is {bad} and I hate it number {index},neg")
    return ("\n".join(lines) + "\n").encode()


def edge(name: str, source: str, source_port: str, target: str, target_port: str) -> dict[str, str]:
    return {
        "id": name,
        "source": source,
        "source_port": source_port,
        "target": target,
        "target_port": target_port,
    }


def text_graph(
    version_id: str, *, vectorizer: bool, vectorizer_config: dict[str, Any] | None = None
) -> dict[str, Any]:
    nodes = [
        {
            "id": "dataset",
            "type": "dataset",
            "version": 1,
            "config": {"dataset_version_id": version_id, "representation": "text"},
        },
        {"id": "split", "type": "split", "version": 1, "config": {}},
        {"id": "classifier", "type": "logistic_regression", "version": 1, "config": {}},
        {"id": "acc", "type": "acc", "version": 1, "config": {}},
        {"id": "fit", "type": "fit_quantifier", "version": 1, "config": {}},
        {"id": "evaluation", "type": "evaluation", "version": 1, "config": {}},
        {"id": "report", "type": "report", "version": 1, "config": {}},
    ]
    edges = [
        edge("d-s", "dataset", "all", "split", "dataset"),
        edge("c-a", "classifier", "classifier", "acc", "classifier"),
        edge("a-f", "acc", "quantifier", "fit", "quantifier"),
        edge("f-e", "fit", "quantifier", "evaluation", "quantifier"),
        edge("e-r", "evaluation", "report", "report", "evaluation"),
    ]
    if vectorizer:
        nodes.append(
            {
                "id": "vec",
                "type": "text_vectorizer",
                "version": 1,
                "config": vectorizer_config or {"min_df": 1},
            }
        )
        edges += [
            edge("s-vt", "split", "train", "vec", "train"),
            edge("s-vs", "split", "test", "vec", "test"),
            edge("vt-f", "vec", "train", "fit", "train"),
            edge("vs-e", "vec", "test", "evaluation", "test"),
        ]
    else:
        edges += [
            edge("s-f", "split", "train", "fit", "train"),
            edge("s-e", "split", "test", "evaluation", "test"),
        ]
    return {"schema_version": 1, "nodes": nodes, "edges": edges}


def run_workflow(
    tmp_path: Path, graph_factory, expect_representation: str = "text"
) -> tuple[Any, str, list[dict[str, Any]], str]:
    database_url = f"sqlite+pysqlite:///{tmp_path / 'text.sqlite3'}"
    artifact_root = tmp_path / "artifacts"
    application = create_app(
        {
            "TESTING": True,
            "QUAPYLAB_DATABASE_URL": database_url,
            "QUAPYLAB_ARTIFACT_ROOT": artifact_root,
        }
    )
    client = application.test_client()
    group_id = str(desktop_actor().group_id)
    project_id = client.post(
        f"/api/v1/groups/{group_id}/projects", json={"name": "Text"}
    ).get_json()["id"]
    version = client.post(
        f"/api/v1/projects/{project_id}/datasets",
        data={"name": "reviews", "file": (BytesIO(reviews_csv()), "reviews.csv")},
    ).get_json()
    assert version["schema"]["representation"] == expect_representation
    workflow = client.post(
        f"/api/v1/projects/{project_id}/workflows",
        json={"name": "Text", "graph": graph_factory(version["id"])},
    )
    assert workflow.status_code == 201, workflow.get_json()
    revision = workflow.get_json()["draft_revision_id"]
    started = client.post(
        f"/api/v1/projects/{project_id}/runs",
        json={"workflow_revision_id": revision, "seed": 3},
    )
    if started.status_code != 202:
        # Rejected before execution: the error body stands in for the node list.
        return client, "rejected", [started.get_json()["error"]], ""
    run_id = started.get_json()["id"]
    backend = ProcessRunBackend(database_url, artifact_root)
    try:
        backend.submit(run_id)
        deadline = time.monotonic() + 60
        status = "queued"
        while time.monotonic() < deadline:
            status = client.get(f"/api/v1/runs/{run_id}").get_json()["status"]
            if status not in {"queued", "preparing", "running", "cancelling"}:
                break
            time.sleep(0.05)
    finally:
        backend.close()
    nodes = client.get(f"/api/v1/runs/{run_id}/nodes").get_json()["items"]
    return client, status, nodes, run_id


def test_text_dataset_flows_through_the_vectorizer_to_a_report(tmp_path: Path) -> None:
    _, status, nodes, _ = run_workflow(
        tmp_path, lambda version_id: text_graph(version_id, vectorizer=True)
    )
    assert status == "succeeded", nodes
    vectorizer = next(node for node in nodes if node["node_type"] == "text_vectorizer")
    assert vectorizer["state"] == "succeeded"
    assert any("vocabulary" in log["message"] for log in vectorizer["logs"])
    assert len(vectorizer["output_artifact_ids"]) == 3


def test_raw_text_reaching_a_classifier_fails_with_actionable_guidance(tmp_path: Path) -> None:
    _, status, nodes, _ = run_workflow(
        tmp_path, lambda version_id: text_graph(version_id, vectorizer=False)
    )
    assert status == "rejected"
    assert nodes[0]["code"] == "incompatible_representation"
    assert "add a text vectorizer" in nodes[0]["message"]


def test_vectorizer_rejects_invalid_configuration_before_running() -> None:
    client = create_app({"TESTING": True}).test_client()
    group_id = str(desktop_actor().group_id)
    project_id = client.post(f"/api/v1/groups/{group_id}/projects", json={"name": "T"}).get_json()[
        "id"
    ]
    version = client.post(
        f"/api/v1/projects/{project_id}/datasets",
        data={"name": "reviews", "file": (BytesIO(reviews_csv()), "reviews.csv")},
    ).get_json()
    for bad in ({"ngram_max": 9}, {"min_df": 0}, {"weighting": "bm25"}, {"max_df": 0}):
        graph = text_graph(version["id"], vectorizer=True, vectorizer_config=bad)
        assert client.post("/api/v1/workflows/validate", json=graph).status_code == 422, bad
    good = text_graph(version["id"], vectorizer=True, vectorizer_config={"min_df": 1})
    assert client.post("/api/v1/workflows/validate", json=good).status_code == 200


def test_standalone_script_vectorizes_text_like_the_lab(tmp_path: Path) -> None:
    client = create_app({"TESTING": True}).test_client()
    group_id = str(desktop_actor().group_id)
    project_id = client.post(f"/api/v1/groups/{group_id}/projects", json={"name": "T"}).get_json()[
        "id"
    ]
    version = client.post(
        f"/api/v1/projects/{project_id}/datasets",
        data={"name": "reviews", "file": (BytesIO(reviews_csv()), "reviews.csv")},
    ).get_json()
    workflow = client.post(
        f"/api/v1/projects/{project_id}/workflows",
        json={"name": "W", "graph": text_graph(version["id"], vectorizer=True)},
    ).get_json()
    bundle = client.get(
        f"/api/v1/workflows/{workflow['id']}/export/quapy-python?include_datasets=true"
    )
    archive = tmp_path / "bundle.zip"
    archive.write_bytes(bundle.data)
    zipfile.ZipFile(archive).extractall(tmp_path / "out")
    script = next((tmp_path / "out").glob("*.py"))
    spec = importlib.util.spec_from_file_location("exported", script)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    collection = module._dataset(module.WORKFLOW["nodes"][0])["all"]
    train, test, vectorizer = module._vectorize(collection, collection, {"min_df": 1})
    assert train.instances.shape[0] == len(collection)
    assert train.instances.shape[1] == len(vectorizer.vocabulary_) > 5


@pytest.mark.parametrize(
    "config", [{"weighting": "counts"}, {"weighting": "binary", "ngram_max": 2}]
)
def test_vectorizer_variants_resolve_to_sklearn_vectorizers(config) -> None:
    from quapylab.execution.runtime_adapters import _text_vectorizer

    vectorizer, resolved = _text_vectorizer({"min_df": 1, **config})
    documents = ["good good movie", "bad movie"]
    matrix = vectorizer.fit_transform(documents)
    assert matrix.shape[0] == 2
    if config["weighting"] == "binary":
        assert matrix.max() == 1
    else:
        assert matrix.max() == 2
    assert resolved["weighting"] == config["weighting"]


def protocol_graph(version_id: str) -> dict[str, Any]:
    graph = text_graph(version_id, vectorizer=True)
    graph["nodes"] = [node for node in graph["nodes"] if node["id"] != "evaluation"] + [
        {"id": "app", "type": "app", "version": 1, "config": {"repeats": 3, "sample_size": 20}},
        {"id": "peval", "type": "protocol_evaluation", "version": 1, "config": {}},
    ]
    graph["edges"] = [
        item for item in graph["edges"] if "evaluation" not in (item["source"], item["target"])
    ] + [
        edge("vs-app", "vec", "test", "app", "collection"),
        edge("f-pe", "fit", "quantifier", "peval", "quantifier"),
        edge("app-pe", "app", "protocol", "peval", "protocol"),
        edge("pe-r", "peval", "report", "report", "evaluation"),
    ]
    return graph


def test_sparse_vectorized_text_supports_protocol_evaluation(tmp_path: Path) -> None:
    _, status, nodes, _ = run_workflow(tmp_path, protocol_graph)
    assert status == "succeeded", [n for n in nodes if n["state"] == "failed"]


def test_run_nodes_describe_their_output_artifacts(tmp_path: Path) -> None:
    _, status, nodes, _ = run_workflow(
        tmp_path, lambda version_id: text_graph(version_id, vectorizer=True)
    )
    assert status == "succeeded", nodes
    for node in nodes:
        assert [item["id"] for item in node["outputs"]] == node["output_artifact_ids"]
    evaluation = next(node for node in nodes if node["node_type"] == "evaluation")
    assert evaluation["outputs"][0]["kind"] == "evaluation-result"
    assert evaluation["outputs"][0]["size_bytes"] > 0
    fit = next(node for node in nodes if node["node_type"] == "fit_quantifier")
    assert fit["outputs"][0]["media_type"].endswith("+pickle")
