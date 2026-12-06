"""The Method comparison node: methods fitted per dataset and scored on shared samples."""

import json
from io import BytesIO
from types import SimpleNamespace
from typing import Any

import pytest

from quapylab.app import create_app
from quapylab.domain.actor import desktop_actor
from quapylab.execution.local_worker import LocalWorker
from quapylab.execution.runtime_adapters import RuntimeNodeExecutor
from quapylab.nodes.registry import default_registry
from quapylab.services.graph_validation import (
    GraphValidationError,
    check_representations,
    validate_workflow,
)
from quapylab.workflow.schemas import WorkflowSpec


def _csv(labels: list[str], per_class: int = 12) -> bytes:
    rows = [
        f"{index + 100 * position},{label}"
        for position, label in enumerate(labels)
        for index in range(per_class)
    ]
    return ("feature,label\n" + "\n".join(rows) + "\n").encode()


def _edge(source: str, source_port: str, target: str, target_port: str) -> dict[str, str]:
    return {
        "id": f"{source}-{source_port}-{target}-{target_port}",
        "source": source,
        "source_port": source_port,
        "target": target,
        "target_port": target_port,
    }


def _node(node_id: str, node_type: str, config: dict[str, Any] | None = None) -> dict[str, Any]:
    return {"id": node_id, "type": node_type, "version": 1, "config": config or {}}


class Lab:
    """An app with a worker, plus helpers to upload datasets and run a comparison graph."""

    def __init__(self) -> None:
        self.application = create_app({"TESTING": True})
        self.client = self.application.test_client()
        group_id = str(desktop_actor().group_id)
        self.project_id = self.client.post(
            f"/api/v1/groups/{group_id}/projects", json={"name": "Method comparison"}
        ).get_json()["id"]
        self.worker = LocalWorker(
            self.application.extensions["quapylab.database"],
            self.application.extensions["quapylab.runs"],
            RuntimeNodeExecutor(self.application.extensions["quapylab.artifacts"]),
        )

    def dataset(self, name: str, labels: list[str]) -> str:
        return self.client.post(
            f"/api/v1/projects/{self.project_id}/datasets",
            data={"name": name, "file": (BytesIO(_csv(labels)), f"{name}.csv")},
        ).get_json()["id"]

    def graph(
        self,
        datasets: list[str],
        methods: list[str],
        comparison_config: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """Datasets d1.. each split into s1..; methods share one classifier; all wired in."""
        config = {
            "datasets": len(datasets),
            "methods": len(methods),
            "sample_size": 4,
            "n_prevalences": 3,
            "repeats": 2,
            **(comparison_config or {}),
        }
        nodes = [
            _node("classifier", "logistic_regression"),
            _node("compare", "method_comparison", config),
        ]
        edges = []
        for number, version in enumerate(datasets, start=1):
            nodes += [
                _node(
                    f"d{number}",
                    "dataset",
                    {"dataset_version_id": version, "label_column": "label"},
                ),
                _node(f"s{number}", "split", {"train_proportion": 0.7}),
            ]
            edges += [
                _edge(f"d{number}", "all", f"s{number}", "dataset"),
                _edge(f"s{number}", "train", "compare", f"train_{number}"),
                _edge(f"s{number}", "test", "compare", f"test_{number}"),
            ]
        for number, method in enumerate(methods, start=1):
            nodes.append(_node(method, method))
            edges += [
                _edge("classifier", "classifier", method, "classifier"),
                _edge(method, "quantifier", "compare", f"method_{number}"),
            ]
        return {"schema_version": 1, "nodes": nodes, "edges": edges}

    def run(self, graph: dict[str, Any]) -> tuple[dict[str, Any], dict[str, Any] | None, str]:
        workflow = self.client.post(
            f"/api/v1/projects/{self.project_id}/workflows",
            json={"name": "Compare", "graph": graph},
        ).get_json()
        run = self.client.post(
            f"/api/v1/projects/{self.project_id}/runs",
            json={"workflow_revision_id": workflow["draft_revision_id"], "seed": 7},
        ).get_json()
        assert self.worker.run_once()
        result = self.client.get(f"/api/v1/runs/{run['id']}").get_json()
        nodes = self.client.get(f"/api/v1/runs/{run['id']}/nodes").get_json()["items"]
        node = next(item for item in nodes if item["node_id"] == "compare")
        if result["status"] != "succeeded":
            return result, None, json.dumps(node.get("error") or result)
        document_id, html_id = node["output_artifact_ids"]
        document = json.loads(self.client.get(f"/api/v1/artifacts/{document_id}/download").data)
        html = self.client.get(f"/api/v1/artifacts/{html_id}/download").data.decode()
        return result, document, html


def test_two_datasets_and_two_methods_give_a_block_per_dataset_and_a_summary() -> None:
    lab = Lab()
    graph = lab.graph(
        [lab.dataset("first", ["negative", "positive"]), lab.dataset("second", ["no", "yes"])],
        ["acc", "pcc"],
    )

    result, document, html = lab.run(graph)

    assert result["status"] == "succeeded", html
    assert document is not None
    assert document["schema_version"] == 2
    # Blocks are named after the node wired to each train port.
    assert [block["dataset_id"] for block in document["datasets"]] == ["s1", "s2"]
    for block in document["datasets"]:
        assert {method["method_id"] for method in block["methods"]} == {"acc", "pcc"}
        assert len(block["paired_sample_ids"]) == 3 * 2  # n_prevalences x repeats
        assert block["failures"] == []
        # Both methods saw exactly the same samples.
        reference = block["methods"][0]["samples"]
        for method in block["methods"][1:]:
            assert [s["true_prevalence"] for s in method["samples"]] == [
                s["true_prevalence"] for s in reference
            ]
    assert [item["method_id"] for item in document["summary"]["average_ranks"]["mae"]]
    assert "Across datasets" in html
    assert "Dataset s1" in html


def test_one_dataset_with_default_settings_is_a_one_block_document() -> None:
    lab = Lab()
    graph = lab.graph([lab.dataset("only", ["negative", "positive"])], ["acc", "pcc"])
    # Only the protocol knobs the test needs; the dataset and method counts are the defaults.
    compare = next(node for node in graph["nodes"] if node["id"] == "compare")
    compare["config"] = {"sample_size": 4, "n_prevalences": 3, "repeats": 1}

    result, document, html = lab.run(graph)

    assert result["status"] == "succeeded", html
    assert document is not None
    (block,) = document["datasets"]
    assert block["protocol"] == "app"
    assert len(block["paired_sample_ids"]) == 3
    assert "Across datasets" not in html


def test_npp_protocol_can_be_chosen() -> None:
    lab = Lab()
    graph = lab.graph(
        [lab.dataset("only", ["negative", "positive"])],
        ["acc", "pcc"],
        {"protocol": "npp", "repeats": 5},
    )

    result, document, html = lab.run(graph)

    assert result["status"] == "succeeded", html
    assert document is not None
    assert document["datasets"][0]["protocol"] == "npp"
    assert len(document["datasets"][0]["paired_sample_ids"]) == 5


def _binary_and_multiclass(lab: Lab) -> list[str]:
    return [
        lab.dataset("binary", ["negative", "positive"]),
        lab.dataset("multiclass", ["a", "b", "c"]),
    ]


def test_a_method_that_cannot_run_on_a_dataset_fails_the_run_by_default() -> None:
    lab = Lab()
    # HDy is binary only, so it cannot be fitted on the three-class dataset.
    result, document, error = lab.run(lab.graph(_binary_and_multiclass(lab), ["acc", "hdy"]))

    assert result["status"] == "failed"
    assert document is None
    assert "hdy failed on dataset s2" in error


def test_skip_leaves_the_method_out_and_records_why() -> None:
    lab = Lab()
    graph = lab.graph(_binary_and_multiclass(lab), ["acc", "hdy"], {"on_error": "skip"})

    result, document, html = lab.run(graph)

    assert result["status"] == "succeeded", html
    assert document is not None
    first, second = document["datasets"]
    assert {method["method_id"] for method in first["methods"]} == {"acc", "hdy"}
    assert first["failures"] == []
    assert [method["method_id"] for method in second["methods"]] == ["acc"]
    assert [failure["method_id"] for failure in second["failures"]] == ["hdy"]
    assert second["failures"][0]["reason"]
    summary = document["summary"]
    assert "hdy" not in summary["values"]["mae"]["s2"]
    hdy_rank = next(i for i in summary["average_ranks"]["mae"] if i["method_id"] == "hdy")
    assert hdy_rank["datasets"] == 1


def test_validation_requires_the_first_dataset_and_two_methods_to_be_connected() -> None:
    lab = Lab()
    graph = lab.graph([lab.dataset("only", ["negative", "positive"])], ["acc", "pcc"])
    graph["edges"] = [edge for edge in graph["edges"] if edge["target_port"] != "method_2"]

    response = lab.client.post("/api/v1/workflows/validate", json=graph)

    assert response.status_code == 422
    assert "method_2" in json.dumps(response.get_json())


def test_extra_dataset_ports_are_optional_past_the_configured_count() -> None:
    lab = Lab()
    graph = lab.graph([lab.dataset("only", ["negative", "positive"])], ["acc", "pcc"])
    # A wire to a port the settings no longer expose is rejected, not silently ignored.
    graph["edges"].append(_edge("s1", "train", "compare", "train_2"))

    response = lab.client.post("/api/v1/workflows/validate", json=graph)

    assert response.status_code == 422
    assert response.get_json()["error"]["code"] == "unknown_port"


def test_raw_text_reaching_any_dataset_port_is_rejected_with_the_port_named() -> None:
    def version(version_id: str) -> Any:
        text = version_id == "text"
        return SimpleNamespace(
            schema={"representation": "text" if text else "precomputed_matrix", "columns": []},
            source={"provider": "quapy"},
            ingestion_report={},
            classes=["0", "1"],
        )

    def dataset(node_id: str, version_id: str) -> dict[str, Any]:
        return _node(node_id, "dataset", {"dataset_version_id": version_id})

    graph = {
        "schema_version": 1,
        "nodes": [
            dataset("numbers", "numeric"),
            dataset("words", "text"),
            _node("classifier", "logistic_regression"),
            _node("acc", "acc"),
            _node("pcc", "pcc"),
            _node("compare", "method_comparison", {"datasets": 2}),
        ],
        "edges": [
            _edge("numbers", "train", "compare", "train_1"),
            _edge("numbers", "test", "compare", "test_1"),
            _edge("words", "train", "compare", "train_2"),
            _edge("words", "test", "compare", "test_2"),
            _edge("classifier", "classifier", "acc", "classifier"),
            _edge("classifier", "classifier", "pcc", "classifier"),
            _edge("acc", "quantifier", "compare", "method_1"),
            _edge("pcc", "quantifier", "compare", "method_2"),
        ],
    }
    spec = WorkflowSpec.model_validate(graph)
    compilation = validate_workflow(spec, default_registry())

    with pytest.raises(GraphValidationError) as raised:
        check_representations(spec, compilation, version)

    ports = {(item["node_id"], item["port"]) for item in raised.value.details}
    assert ports == {("compare", "train_2"), ("compare", "test_2")}
