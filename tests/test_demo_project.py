import time
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

from quapylab.app import create_app
from quapylab.domain.actor import desktop_actor
from quapylab.execution.backends import ProcessRunBackend
from quapylab.nodes.registry import default_registry
from quapylab.services.demo import DEMO_WORKFLOWS
from quapylab.services.graph_validation import (
    check_representations,
    check_required_settings,
    validate_workflow,
)
from quapylab.workflow.schemas import WorkflowSpec

VERSIONS = {"hp": "v-hp", "wdbc": "v-wdbc", "spambase": "v-spam"}


def fake_version(version_id: str) -> Any:
    text = version_id == "v-hp"
    return SimpleNamespace(
        schema={"representation": "text" if text else "precomputed_matrix", "columns": []},
        source={"provider": "quapy"},
        ingestion_report={},
        classes=["0", "1"],
    )


@pytest.mark.parametrize(("title", "build"), DEMO_WORKFLOWS)
def test_every_demo_workflow_is_a_valid_graph(title: str, build: Any) -> None:
    registry = default_registry()
    spec = WorkflowSpec.model_validate(build(VERSIONS))

    compilation = validate_workflow(spec, registry)
    check_required_settings(spec, registry)
    check_representations(spec, compilation, fake_version)

    # No node is orphaned: the examples are meant to be read as one connected picture.
    touched = {edge.source for edge in spec.edges} | {edge.target for edge in spec.edges}
    assert touched == {node.id for node in spec.nodes}, title
    # Positions are set so the canvas opens readable, without overlapping nodes.
    positions = [(node.position.x, node.position.y) for node in spec.nodes if node.position]
    assert len(positions) == len(spec.nodes), title
    for index, (x, y) in enumerate(positions):
        for other_x, other_y in positions[index + 1 :]:
            # A node card is about 230 x 150: nothing may sit on top of its neighbours.
            assert abs(x - other_x) >= 230 or abs(y - other_y) >= 150, (title, x, y)


def test_the_demo_covers_the_advertised_techniques() -> None:
    kinds = {
        title: {node["type"] for node in build(VERSIONS)["nodes"]}
        for title, build in DEMO_WORKFLOWS
    }
    texts, tabular, tuning, comparing, across = kinds.values()
    assert "text_vectorizer" in texts
    assert {"preprocessing", "protocol_evaluation"} <= tabular
    assert {"model_selection", "apply_preprocessor", "save_model"} <= tuning
    assert {"evaluation_comparison", "hdy", "emq"} <= comparing
    assert {"method_comparison", "preprocessing", "pacc"} <= across
    assert "protocol_evaluation" not in across  # the node does the fitting and scoring itself


QUAPY_DATA = Path.home() / "quapy_data"
needs_quapy_data = pytest.mark.skipif(
    not (
        (QUAPY_DATA / "reviews" / "hp").exists()
        and (QUAPY_DATA / "uci_datasets" / "wdbc.pkl").exists()
        and (QUAPY_DATA / "uci_datasets" / "spambase.pkl").exists()
    ),
    reason="the demo datasets are downloaded by QuaPy on first use; not cached on this machine",
)


@needs_quapy_data
def test_the_demo_project_is_created_and_every_workflow_runs(tmp_path: Path) -> None:
    database_url = f"sqlite+pysqlite:///{tmp_path / 'demo.sqlite3'}"
    artifact_root = tmp_path / "artifacts"
    client = create_app(
        {
            "TESTING": True,
            "QUAPYLAB_DATABASE_URL": database_url,
            "QUAPYLAB_ARTIFACT_ROOT": artifact_root,
        }
    ).test_client()
    group_id = str(desktop_actor().group_id)

    created = client.post(f"/api/v1/groups/{group_id}/projects/demo")
    assert created.status_code == 201, created.get_json()
    project = created.get_json()
    assert project["name"] == "QuaPy Lab demo"
    project_id = project["id"]

    datasets = client.get(f"/api/v1/projects/{project_id}/datasets").get_json()["items"]
    assert len(datasets) == 3
    workflows = client.get(f"/api/v1/projects/{project_id}/workflows").get_json()["items"]
    assert [item["name"] for item in workflows] == sorted(title for title, _ in DEMO_WORKFLOWS)

    backend = ProcessRunBackend(database_url, artifact_root)
    outcomes: dict[str, list[dict[str, Any]]] = {}
    try:
        for item in workflows:
            started = client.post(
                f"/api/v1/projects/{project_id}/runs",
                json={"workflow_revision_id": item["draft_revision_id"], "seed": 1},
            )
            assert started.status_code == 202, (item["name"], started.get_json())
            run_id = started.get_json()["id"]
            backend.submit(run_id)
            deadline = time.monotonic() + 300
            status = "queued"
            while time.monotonic() < deadline:
                status = client.get(f"/api/v1/runs/{run_id}").get_json()["status"]
                if status not in {"queued", "preparing", "running", "cancelling"}:
                    break
                time.sleep(0.2)
            nodes = client.get(f"/api/v1/runs/{run_id}/nodes").get_json()["items"]
            assert status == "succeeded", (item["name"], [n for n in nodes if n["error"]])
            outcomes[item["name"]] = nodes
    finally:
        backend.close()

    # Workflow 3 leaves a tuned, reusable model in the library.
    [saved] = client.get(f"/api/v1/projects/{project_id}/models").get_json()["items"]
    assert saved["name"] == "Demo: spambase PACC (tuned)"
    assert saved["manifest"]["preprocessors"] == ["preprocessing"]
    # Workflow 4 ranks all four methods on the same samples.
    comparison_nodes = outcomes["4 · Comparing four quantifiers (spambase)"]
    comparison = next(n for n in comparison_nodes if n["node_type"] == "evaluation_comparison")
    assert any("Compared and ranked 4 methods" in log["message"] for log in comparison["logs"])

    # Workflow 5 fits three methods on each of two datasets inside a single node.
    across_nodes = outcomes["5 · Comparing methods across datasets (breast cancer and spambase)"]
    across = next(n for n in across_nodes if n["node_type"] == "method_comparison")
    assert any("Compared 3 methods on 2 datasets" in log["message"] for log in across["logs"])

    # A second demo does not clash with the first.
    again = client.post(f"/api/v1/groups/{group_id}/projects/demo").get_json()
    assert again["name"] == "QuaPy Lab demo (2)"
