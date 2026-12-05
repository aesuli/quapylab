import json
from pathlib import Path
from typing import Any

from tests.test_model_library import Lab, node, training_workflow
from tests.test_text_vectorizer import edge

NEW_ROWS = [
    ("basic", "north", 12),
    ("basic", "south", 20),
    ("premium", "east", 70),
    ("premium", "north", 65),
    ("basic", "east", 15),
    ("premium", "south", 80),
]


def new_data(columns: tuple[str, ...] = ("plan", "region", "usage")) -> bytes:
    rows = [dict(zip(("plan", "region", "usage"), row, strict=True)) for row in NEW_ROWS]
    lines = [",".join(columns)]
    lines += [",".join(str(row[name]) for name in columns) for row in rows]
    return ("\n".join(lines) + "\n").encode()


def predict_graph(model_id: str, *, with_preprocessor: bool = True):
    nodes = [
        node("load", "load_model", {"model_id": model_id}),
        node("predict", "predict_prevalence"),
    ]
    edges = [
        edge("d-p", "dataset", "all", "predict", "collection"),
        edge("l-q", "load", "quantifier", "predict", "quantifier"),
    ]
    if with_preprocessor:
        edges.append(edge("l-p", "load", "preprocessor", "predict", "preprocessor"))
    return nodes, edges


FEATURE_ROLES = {"plan": "categorical", "region": "categorical", "usage": "feature"}


def unlabelled(lab: Lab, content: bytes, name: str, node_id: str = "dataset") -> dict:
    """The import wizard may guess a label from the last column; these files have none."""
    header = content.decode().splitlines()[0].split(",")
    return lab.add_dataset(content, name, node_id, {key: FEATURE_ROLES[key] for key in header})


def trained_lab(tmp_path: Path) -> tuple[Lab, str]:
    lab = Lab(tmp_path)
    assert lab.run(*training_workflow())[0] == "succeeded"
    return lab, lab.models()[0]["id"]


def prediction(lab: Lab, nodes: list[dict[str, Any]]) -> dict[str, Any]:
    return lab.result(nodes, "predict")


def test_a_saved_model_predicts_prevalence_for_unlabelled_data(tmp_path: Path) -> None:
    lab, model_id = trained_lab(tmp_path)
    data = unlabelled(lab, new_data(), "new.csv")

    status, nodes = lab.run(*predict_graph(model_id), dataset=data)

    assert status == "succeeded", nodes
    result = prediction(lab, nodes)
    assert result["classes"] == ["no_c", "yes_c"]
    assert result["instances"] == len(NEW_ROWS)
    assert result["method"] == "acc"
    assert result["model_id"] == model_id
    assert abs(sum(result["estimated_prevalence"].values()) - 1) < 1e-6
    predict = next(n for n in nodes if n["node_id"] == "predict")
    assert any(
        "Estimated class prevalence over 6 instances" in log["message"] for log in predict["logs"]
    )

    # The CSV export is a plain class/prevalence table.
    artifact_id = predict["output_artifact_ids"][0]
    csv_text = lab.client.get(f"/api/v1/artifacts/{artifact_id}/evaluation.csv").data.decode()
    lines = csv_text.strip().splitlines()
    assert lines[0] == "class,estimated_prevalence"
    assert {line.split(",")[0] for line in lines[1:]} == {"no_c", "yes_c"}


def test_columns_in_another_order_are_reordered_but_missing_ones_are_refused(
    tmp_path: Path,
) -> None:
    lab, model_id = trained_lab(tmp_path)
    ordered = unlabelled(lab, new_data(), "ordered.csv")
    shuffled = unlabelled(lab, new_data(("usage", "region", "plan")), "shuffled.csv")
    partial = unlabelled(lab, new_data(("plan", "usage")), "partial.csv")

    _, expected = lab.run(*predict_graph(model_id), dataset=ordered)
    status, nodes = lab.run(*predict_graph(model_id), dataset=shuffled)
    assert status == "succeeded", nodes
    predict = next(n for n in nodes if n["node_id"] == "predict")
    assert any("Reordered the columns" in log["message"] for log in predict["logs"])
    assert (
        prediction(lab, nodes)["estimated_prevalence"]
        == prediction(lab, expected)["estimated_prevalence"]
    )

    status, nodes = lab.run(*predict_graph(model_id), dataset=partial)
    assert status == "failed"
    failed = next(n for n in nodes if n["state"] == "failed")
    assert "Missing: region" in failed["error"]["message"]


def test_apply_preprocessor_also_accepts_unlabelled_data(tmp_path: Path) -> None:
    lab, model_id = trained_lab(tmp_path)
    data = unlabelled(lab, new_data(), "new.csv")
    nodes = [
        node("load", "load_model", {"model_id": model_id}),
        node("apply", "apply_preprocessor"),
        node("predict", "predict_prevalence"),
    ]
    edges = [
        edge("d-a", "dataset", "all", "apply", "collection"),
        edge("l-p", "load", "preprocessor", "apply", "preprocessor"),
        edge("a-p", "apply", "collection", "predict", "collection"),
        edge("l-q", "load", "quantifier", "predict", "quantifier"),
    ]
    status, run_nodes = lab.run(nodes, edges, dataset=data)
    assert status == "succeeded", run_nodes
    assert prediction(lab, run_nodes)["instances"] == len(NEW_ROWS)


def test_validation_explains_what_unlabelled_data_can_and_cannot_do(tmp_path: Path) -> None:
    lab, model_id = trained_lab(tmp_path)
    data = unlabelled(lab, new_data(), "new.csv")

    assert lab.validate(*predict_graph(model_id), dataset=data).status_code == 200

    # Raw categorical columns need the model's preprocessor.
    bare = lab.validate(*predict_graph(model_id, with_preprocessor=False), dataset=data)
    assert bare.status_code == 422
    assert "categorical encoder" in bare.get_json()["error"]["message"]

    # Splitting, fitting or evaluating need labels.
    split = lab.validate(
        [node("split", "split")], [edge("d-s", "dataset", "all", "split", "dataset")], dataset=data
    )
    assert split.status_code == 422
    assert "needs labelled data" in split.get_json()["error"]["message"]

    # A labelled dataset is fine too: its labels are simply ignored.
    assert lab.validate(*predict_graph(model_id)).status_code == 200


def test_the_standalone_script_predicts_with_a_model_trained_in_the_same_workflow(
    tmp_path: Path,
) -> None:
    from tests.test_model_library import _exported_module

    lab = Lab(tmp_path)
    nodes, edges = training_workflow()
    data = unlabelled(lab, new_data(), "new.csv", "new_data")
    nodes += [node("predict", "predict_prevalence")]
    edges += [
        edge("n-p", "new_data", "all", "predict", "collection"),
        edge("f-p", "fit", "quantifier", "predict", "quantifier"),
        edge("e-p", "encoder", "preprocessor", "predict", "preprocessor"),
    ]
    module = _exported_module(lab, tmp_path, [data, *nodes], edges, "predict-script")
    results = module.run()
    assert results["predict"]["instances"] == len(NEW_ROWS)
    assert set(results["predict"]["estimated_prevalence"]) == {"no_c", "yes_c"}
    json.dumps(results["predict"])
