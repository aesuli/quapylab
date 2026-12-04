import json
from io import BytesIO
from types import SimpleNamespace

import pytest

from quapylab.app import create_app
from quapylab.domain.actor import desktop_actor
from quapylab.execution.runtime_adapters import DatasetConfig, _csv_labelled_collection
from quapylab.services.tabular import (
    ParseOptions,
    detect_options,
    infer_columns,
    parse_table,
    validate_roles,
)

EUROPEAN = "id;größe;gewicht;klasse\n1;1,5;70,2;a\n2;1,8;;b\n3;1,6;65,0;a\n4;1,7;80,5;b\n"


def analyse(content: bytes, name: str = "data.csv"):
    options = detect_options(content, name)
    table = parse_table(content, options)
    return options, table, infer_columns(table, options)


def test_detects_semicolon_delimiter_decimal_comma_and_legacy_encoding() -> None:
    content = EUROPEAN.encode("cp1252")
    options, table, columns = analyse(content)
    assert (options.delimiter, options.decimal, options.encoding) == (";", ",", "cp1252")
    assert table.columns == ["id", "größe", "gewicht", "klasse"]
    by_name = {column.name: column for column in columns}
    assert by_name["größe"].type == "number"
    assert by_name["gewicht"].missing == 1 and by_name["gewicht"].nullable
    assert [by_name[name].role for name in ("id", "größe", "gewicht", "klasse")] == [
        "ignore",
        "feature",
        "feature",
        "label",
    ]


def test_detects_tab_and_pipe_delimiters() -> None:
    assert detect_options(b"a\tb\tc\n1\t2\t3\n", "x.txt").delimiter == "\t"
    assert detect_options(b"a|b|c\n1|2|3\n", "x.csv").delimiter == "|"


def test_missing_value_tokens_and_headerless_files() -> None:
    options = ParseOptions(has_header=False, missing_values=("?", ""))
    table = parse_table(b"1,?\n2,3\n", options)
    assert table.columns == ["column_1", "column_2"]
    assert table.rows == [["1", None], ["2", "3"]]


def test_ragged_rows_report_the_line_and_hint_at_the_delimiter() -> None:
    with pytest.raises(ValueError, match="Line 3 has 2 fields.*delimiter"):
        parse_table(b"a,b,c\n1,2,3\n4,5\n", ParseOptions())


def test_long_free_text_is_suggested_as_the_text_column() -> None:
    review = "this product is genuinely wonderful and I would happily buy it again"
    rows = "\n".join(f'"{review} {index}",{"pos" if index % 2 else "neg"}' for index in range(20))
    _, table, columns = analyse(f"review,sentiment\n{rows}\n".encode())
    assert [column.role for column in columns] == ["text", "label"]
    assert validate_roles(columns) == ("sentiment", "text")


def test_role_validation_rejects_inconsistent_assignments() -> None:
    _, _, columns = analyse(b"a,b,label\n1,x,p\n2,y,q\n3,z,p\n")
    by_name = {column.name: column for column in columns}
    by_name["b"].role = "feature"
    with pytest.raises(ValueError, match="cannot be a numeric feature"):
        validate_roles(columns)
    by_name["b"].role = "label"
    with pytest.raises(ValueError, match="At most one column"):
        validate_roles(columns)


def project_client():
    client = create_app({"TESTING": True}).test_client()
    group_id = str(desktop_actor().group_id)
    project = client.post(f"/api/v1/groups/{group_id}/projects", json={"name": "P"}).get_json()
    return client, project["id"]


def test_analyze_endpoint_reports_columns_roles_and_class_distribution() -> None:
    client, project_id = project_client()
    response = client.post(
        f"/api/v1/projects/{project_id}/datasets/analyze",
        data={"file": (BytesIO(EUROPEAN.encode("cp1252")), "daten.csv")},
    )
    assert response.status_code == 200
    report = response.get_json()
    assert report["parse"]["delimiter"] == ";" and report["parse"]["decimal"] == ","
    assert report["label_column"] == "klasse"
    assert report["class_distribution"] == {"a": 2, "b": 2}
    assert report["row_count"] == 4 and len(report["preview"]) == 4
    # Nothing was stored.
    assert client.get(f"/api/v1/projects/{project_id}/datasets").get_json()["items"] == []


def test_ingest_honours_explicit_parse_options_and_role_overrides() -> None:
    client, project_id = project_client()
    response = client.post(
        f"/api/v1/projects/{project_id}/datasets",
        data={
            "name": "euro",
            "file": (BytesIO(EUROPEAN.encode("cp1252")), "daten.csv"),
            "parse": json.dumps({"missing_values": ["", "NA"]}),
            "column_roles": json.dumps({"gewicht": "ignore"}),
        },
    )
    assert response.status_code == 201
    version = response.get_json()
    roles = {column["name"]: column["role"] for column in version["schema"]["columns"]}
    assert roles == {"id": "ignore", "größe": "feature", "gewicht": "ignore", "klasse": "label"}
    assert version["classes"] == ["a", "b"]

    bad = client.post(
        f"/api/v1/projects/{project_id}/datasets",
        data={
            "name": "bad",
            "file": (BytesIO(b"a,b\n1,2\n"), "x.csv"),
            "column_roles": json.dumps({"nope": "label"}),
        },
    )
    assert bad.status_code == 400


def version_for_runtime(content: bytes, name: str = "d.csv"):
    client, project_id = project_client()
    version = client.post(
        f"/api/v1/projects/{project_id}/datasets",
        data={"name": "d", "file": (BytesIO(content), name)},
    ).get_json()
    return SimpleNamespace(
        schema=version["schema"],
        ingestion_report=version["ingestion_report"],
        source=version["source"],
        classes=version["classes"],
    )


def test_runtime_reads_the_source_with_the_stored_parse_options() -> None:
    content = EUROPEAN.encode("cp1252")
    version = version_for_runtime(content)
    collection = _csv_labelled_collection(
        content, version, DatasetConfig(str(1), "tabular", None, None, None)
    )
    assert collection.instances.shape == (4, 2)  # id is ignored, so two numeric features remain
    assert collection.instances[0].tolist() == [1.5, 70.2]
    assert collection.instances[1][1] != collection.instances[1][1]  # missing -> NaN
    assert list(collection.classes_) == ["a", "b"]


def test_runtime_builds_a_text_collection_from_the_text_role() -> None:
    review = "this product is genuinely wonderful and I would happily buy it again"
    body = "\n".join(f"{review} {i},{'pos' if i % 2 else 'neg'}" for i in range(12))
    content = f"review,sentiment\n{body}\n".encode()
    version = version_for_runtime(content)
    collection = _csv_labelled_collection(
        content, version, DatasetConfig("x", "text", None, None, None)
    )
    assert collection.instances.shape == (12,)
    assert collection.instances[0].startswith("this product")


def test_standalone_quapy_export_reads_the_source_with_its_stored_parse_options(tmp_path) -> None:
    import importlib.util
    import zipfile

    client, project_id = project_client()
    rows = "\n".join(f"{i};{i % 7},5;{(i * 3) % 11},25;{'a' if i % 3 else 'b'}" for i in range(30))
    version = client.post(
        f"/api/v1/projects/{project_id}/datasets",
        data={
            "name": "eu",
            "file": (BytesIO(f"id;x1;x2;klasse\n{rows}\n".encode("cp1252")), "eu.csv"),
        },
    ).get_json()
    graph = {
        "schema_version": 1,
        "nodes": [
            {
                "id": "d",
                "type": "dataset",
                "version": 1,
                "position": {"x": 0, "y": 0},
                "config": {"dataset_version_id": version["id"]},
            }
        ],
        "edges": [],
    }
    workflow = client.post(
        f"/api/v1/projects/{project_id}/workflows", json={"name": "W", "graph": graph}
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
    assert collection.instances.shape == (30, 2)
    assert collection.instances[0].tolist() == [0.5, 0.25]


def _quapy_ingest(monkeypatch, instances_train, instances_test):
    import numpy as np
    from quapy.data import Dataset, LabelledCollection

    from quapylab.services import datasets as module

    train = LabelledCollection(instances_train, np.array([0, 1] * (len(instances_train) // 2)))
    test = LabelledCollection(instances_test, np.array([0, 1, 1, 1]))
    monkeypatch.setattr(module, "_load_quapy", lambda *args: Dataset(train, test))
    client, project_id = project_client()
    response = client.post(
        f"/api/v1/projects/{project_id}/datasets/quapy",
        json={"source_id": "uci_binary", "dataset_name": "iris.1", "options": {}},
    )
    assert response.status_code == 201, response.get_json()
    return response.get_json()


def test_quapy_matrix_dataset_describes_width_and_splits_instead_of_inventing_columns(
    monkeypatch,
) -> None:
    import numpy as np

    version = _quapy_ingest(monkeypatch, np.random.rand(10, 4), np.random.rand(4, 4))
    assert version["schema"]["columns"] == []
    assert version["schema"]["n_features"] == 4
    assert version["schema"]["sparse"] is False
    assert version["schema"]["representation"] == "precomputed_matrix"
    assert version["ingestion_report"]["class_distribution"] == {
        "training": {"0": 5, "1": 5},
        "test": {"0": 1, "1": 3},
    }


def test_quapy_text_dataset_exposes_one_document_column(monkeypatch) -> None:
    import numpy as np

    docs = np.array([f"document {i}" for i in range(10)], dtype=object)
    version = _quapy_ingest(monkeypatch, docs, np.array(["a", "b", "c", "d"], dtype=object))
    assert version["schema"]["representation"] == "text"
    assert [(c["name"], c["role"]) for c in version["schema"]["columns"]] == [("document", "text")]
    assert version["schema"]["n_features"] is None


def test_numeric_columns_take_precedence_over_a_free_text_column_in_suggestions() -> None:
    comment = "a comment long enough to look like free text rather than a short category"
    rows = "\n".join(f"{i},{i * 2.5},{comment} {i},{'a' if i % 2 else 'b'}" for i in range(10))
    _, _, columns = analyse(f"id,height,comment,klass\n{rows}\n".encode())
    assert {column.name: column.role for column in columns} == {
        "id": "ignore",
        "height": "feature",
        "comment": "ignore",
        "klass": "label",
    }
