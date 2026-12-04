import importlib.util
import zipfile
from io import BytesIO
from pathlib import Path
from typing import Any

from quapylab.app import create_app
from quapylab.domain.actor import desktop_actor
from quapylab.services.tabular import ColumnInfo, validate_roles
from tests.test_text_vectorizer import edge


def churn_csv() -> bytes:
    lines = ["plan,region,usage,churn"]
    for index in range(40):
        churned = index % 2 == 0
        plan = "basic" if churned else "premium"
        region = ["north", "south", "east"][index % 3]
        usage = 10 + index if churned else 50 + index
        lines.append(f"{plan},{region},{usage},{'yes_c' if churned else 'no_c'}")
    lines.append("basic,,12,yes_c")
    return ("\n".join(lines) + "\n").encode()


def graph(
    version_id: str, *, encoder: bool, config: dict[str, Any] | None = None
) -> dict[str, Any]:
    nodes = [
        {
            "id": "dataset",
            "type": "dataset",
            "version": 1,
            "config": {"dataset_version_id": version_id},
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
    if encoder:
        nodes.append(
            {"id": "enc", "type": "categorical_encoder", "version": 1, "config": config or {}}
        )
        edges += [
            edge("s-et", "split", "train", "enc", "train"),
            edge("s-es", "split", "test", "enc", "test"),
            edge("et-f", "enc", "train", "fit", "train"),
            edge("es-e", "enc", "test", "evaluation", "test"),
        ]
    else:
        edges += [
            edge("s-f", "split", "train", "fit", "train"),
            edge("s-e", "split", "test", "evaluation", "test"),
        ]
    return {"schema_version": 1, "nodes": nodes, "edges": edges}


def _upload(client: Any, project_id: str) -> dict[str, Any]:
    return client.post(
        f"/api/v1/projects/{project_id}/datasets",
        data={"name": "churn", "file": (BytesIO(churn_csv()), "churn.csv")},
    ).get_json()


def test_string_columns_are_suggested_as_categorical() -> None:
    client = create_app({"TESTING": True}).test_client()
    group_id = str(desktop_actor().group_id)
    project_id = client.post(f"/api/v1/groups/{group_id}/projects", json={"name": "C"}).get_json()[
        "id"
    ]
    analysis = client.post(
        f"/api/v1/projects/{project_id}/datasets/analyze",
        data={"file": (BytesIO(churn_csv()), "churn.csv")},
    ).get_json()
    roles = {column["name"]: column["role"] for column in analysis["columns"]}
    assert roles == {
        "plan": "categorical",
        "region": "categorical",
        "usage": "feature",
        "churn": "label",
    }


def test_categorical_role_is_valid_alongside_numeric_features_but_not_text() -> None:
    def info(name: str, role: str) -> ColumnInfo:
        return ColumnInfo(name, "string", False, 0, 3, role=role)

    assert validate_roles([info("a", "categorical"), info("y", "label")])[1] == "tabular"
    try:
        validate_roles([info("a", "categorical"), info("t", "text")])
    except ValueError as error:
        assert "either text" in str(error)
    else:
        raise AssertionError("categorical + text must be rejected")


def test_encoder_makes_a_categorical_dataset_runnable(tmp_path: Path) -> None:
    def factory(version_id: str) -> dict[str, Any]:
        return graph(version_id, encoder=True)

    # The shared helper uploads its own dataset; swap its CSV for this test.
    import tests.test_text_vectorizer as helper

    original = helper.reviews_csv
    helper.reviews_csv = churn_csv
    try:
        _, status, nodes, _ = _run(tmp_path, factory)
    finally:
        helper.reviews_csv = original
    assert status == "succeeded", nodes
    encoder = next(node for node in nodes if node["node_type"] == "categorical_encoder")
    assert any("categorical columns" in log["message"] for log in encoder["logs"])


def _run(tmp_path: Path, factory: Any) -> Any:
    import tests.test_text_vectorizer as helper

    return helper.run_workflow(tmp_path, factory, expect_representation="tabular")


def test_categorical_data_without_an_encoder_fails_with_guidance(tmp_path: Path) -> None:
    import tests.test_text_vectorizer as helper

    original = helper.reviews_csv
    helper.reviews_csv = churn_csv
    try:
        _, status, nodes, _ = _run(tmp_path, lambda v: graph(v, encoder=False))
    finally:
        helper.reviews_csv = original
    assert status == "rejected"
    assert "categorical encoder" in nodes[0]["message"]


def test_encoder_configuration_is_validated() -> None:
    client = create_app({"TESTING": True}).test_client()
    group_id = str(desktop_actor().group_id)
    project_id = client.post(f"/api/v1/groups/{group_id}/projects", json={"name": "C"}).get_json()[
        "id"
    ]
    version = _upload(client, project_id)
    for bad in ({"encoding": "hash"}, {"min_frequency": 0}, {"unknown": 1}):
        response = client.post(
            "/api/v1/workflows/validate", json=graph(version["id"], encoder=True, config=bad)
        )
        assert response.status_code == 422, bad
    ok = graph(version["id"], encoder=True, config={"encoding": "ordinal"})
    assert client.post("/api/v1/workflows/validate", json=ok).status_code == 200


def test_standalone_script_encodes_like_the_lab(tmp_path: Path) -> None:
    client = create_app({"TESTING": True}).test_client()
    group_id = str(desktop_actor().group_id)
    project_id = client.post(f"/api/v1/groups/{group_id}/projects", json={"name": "C"}).get_json()[
        "id"
    ]
    version = _upload(client, project_id)
    workflow = client.post(
        f"/api/v1/projects/{project_id}/workflows",
        json={"name": "W", "graph": graph(version["id"], encoder=True)},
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
    train, _, _ = module._encode(collection, collection, {})
    # plan (2) + region (3 + missing) one-hot columns, plus the numeric usage column.
    assert train.instances.shape[1] == 2 + 4 + 1


def _project_with(client: Any, content: bytes, filename: str) -> dict[str, Any]:
    group_id = str(desktop_actor().group_id)
    project_id = client.post(f"/api/v1/groups/{group_id}/projects", json={"name": "V"}).get_json()[
        "id"
    ]
    return client.post(
        f"/api/v1/projects/{project_id}/datasets",
        data={"name": "d", "file": (BytesIO(content), filename)},
    ).get_json()


def test_validation_flags_missing_encoder_before_running() -> None:
    client = create_app({"TESTING": True}).test_client()
    version = _project_with(client, churn_csv(), "churn.csv")

    bad = client.post("/api/v1/workflows/validate", json=graph(version["id"], encoder=False))
    assert bad.status_code == 422
    body = bad.get_json()["error"]
    assert body["code"] == "incompatible_representation"
    assert "categorical encoder" in body["message"]
    assert body["details"][0]["node_id"] == "fit"

    good = client.post("/api/v1/workflows/validate", json=graph(version["id"], encoder=True))
    assert good.status_code == 200


def test_validation_flags_wrong_transformer_for_the_data() -> None:
    from tests.test_text_vectorizer import reviews_csv, text_graph

    client = create_app({"TESTING": True}).test_client()
    numeric = _project_with(client, churn_csv(), "churn.csv")
    text = _project_with(client, reviews_csv(), "reviews.csv")

    vectorizer_on_tabular = text_graph(numeric["id"], vectorizer=True)
    vectorizer_on_tabular["nodes"][0]["config"].pop("representation")
    response = client.post("/api/v1/workflows/validate", json=vectorizer_on_tabular)
    assert response.status_code == 422
    assert response.get_json()["error"]["code"] == "incompatible_representation"

    no_vectorizer = text_graph(text["id"], vectorizer=False)
    response = client.post("/api/v1/workflows/validate", json=no_vectorizer)
    assert "text vectorizer" in response.get_json()["error"]["message"]
    assert (
        client.post(
            "/api/v1/workflows/validate", json=text_graph(text["id"], vectorizer=True)
        ).status_code
        == 200
    )


def test_unresolvable_datasets_are_not_guessed_about() -> None:
    client = create_app({"TESTING": True}).test_client()
    unselected = graph("missing-version", encoder=False)
    assert client.post("/api/v1/workflows/validate", json=unselected).status_code == 200
