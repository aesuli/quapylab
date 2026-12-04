"""CSV/TSV ingestion and immutable dataset-version persistence."""

from __future__ import annotations

import pickle
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from quapylab.domain.actor import ActorContext
from quapylab.persistence.models import Dataset, DatasetVersion
from quapylab.services.artifacts import ArtifactService
from quapylab.services.authorization import AuthorizationError
from quapylab.services.projects import ProjectService
from quapylab.services.tabular import (
    ColumnInfo,
    ParsedTable,
    ParseOptions,
    detect_options,
    infer_columns,
    parse_table,
    validate_roles,
)


class DatasetService:
    def __init__(self, artifacts: ArtifactService) -> None:
        self._projects = ProjectService()
        self._artifacts = artifacts

    def analyze(
        self,
        session: Session,
        *,
        actor: ActorContext,
        project_id: str,
        filename: str,
        content: bytes,
        parse_options: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """Describe an uploaded file without storing it: parsing, column types, suggested roles."""
        self._projects._project_for_edit(session, actor, project_id)
        options, table, columns = _analyze_content(filename, content, parse_options)
        label, representation = validate_roles(columns)
        return {
            "parse": options.to_json(),
            "columns": [column.to_json() for column in columns],
            "row_count": len(table.rows),
            "label_column": label,
            "representation": representation,
            "preview": [_row_dict(table.columns, row) for row in table.rows[:10]],
            "class_distribution": _class_distribution(table, label),
        }

    def ingest(
        self,
        session: Session,
        *,
        actor: ActorContext,
        project_id: str,
        name: str,
        filename: str,
        content: bytes,
        label_column: str | None = None,
        parse_options: dict[str, Any] | None = None,
        column_roles: dict[str, str] | None = None,
    ) -> DatasetVersion:
        project = self._projects._project_for_edit(session, actor, project_id)
        if not name.strip() or not filename:
            raise ValueError("Dataset name and source filename are required.")
        options, table, columns = _analyze_content(filename, content, parse_options)
        by_name = {column.name: column for column in columns}
        if label_column is not None:
            if label_column not in by_name:
                raise ValueError("The label column does not exist in the dataset.")
            column_roles = {**(column_roles or {}), label_column: "label"}
        for column_name, role in (column_roles or {}).items():
            if column_name not in by_name:
                raise ValueError(f"Unknown column {column_name!r} in the role assignment.")
            by_name[column_name].role = role
        if label_column is not None:
            for column in columns:
                if column.role == "label" and column.name != label_column:
                    column.role = "ignore"
        label_column, representation = validate_roles(columns)
        classes_by_count = _class_distribution(table, label_column)
        if label_column is not None:
            label_index = table.columns.index(label_column)
            if any(row[label_index] is None for row in table.rows):
                raise ValueError("Dataset labels must be present for every row.")
        schema = {
            "columns": [
                {
                    "name": column.name,
                    "type": column.type,
                    "nullable": column.nullable,
                    "missing": column.missing,
                    "distinct": column.distinct,
                    "role": column.role,
                }
                for column in columns
            ],
            "representation": representation,
        }
        classes = sorted(classes_by_count)
        fmt = "tsv" if options.delimiter == "	" else "csv"
        source_artifact = self._artifacts.create(
            session,
            group_id=project.group_id,
            kind="dataset-source",
            media_type="text/tab-separated-values" if fmt == "tsv" else "text/csv",
            content=content,
            serialization={"format": fmt, "filename": filename},
        )
        dataset = Dataset(
            project_id=project.id, name=name.strip(), is_labelled=label_column is not None
        )
        session.add(dataset)
        session.flush()
        version = DatasetVersion(
            dataset_id=dataset.id,
            schema=schema,
            row_count=len(table.rows),
            classes=classes,
            source={
                "filename": filename,
                "format": fmt,
                "artifact_id": source_artifact.id,
                "parse": options.to_json(),
            },
            artifact_hashes=[source_artifact.sha256],
            ingestion_report={
                "preview": [_row_dict(table.columns, row) for row in table.rows[:100]],
                "label_column": label_column,
                "class_distribution": classes_by_count,
            },
        )
        session.add(version)
        session.flush()
        dataset.current_version_id = version.id
        return version

    @staticmethod
    def quapy_sources() -> list[dict[str, Any]]:
        from quapy.data import datasets  # type: ignore[import-untyped]

        return [
            {
                "id": "reviews",
                "label": "Reviews sentiment",
                "datasets": datasets.REVIEWS_SENTIMENT_DATASETS,
                "options": {"tfidf": "boolean", "min_df": "integer|null"},
            },
            {
                "id": "twitter",
                "label": "Twitter sentiment",
                "datasets": datasets.TWITTER_SENTIMENT_DATASETS_TEST,
                "options": {"for_model_selection": "boolean", "min_df": "integer|null"},
            },
            {
                "id": "uci_binary",
                "label": "UCI binary",
                "datasets": datasets.UCI_BINARY_DATASETS,
                "options": {"test_split": "number", "standardize": "boolean"},
            },
            {
                "id": "uci_multiclass",
                "label": "UCI multiclass",
                "datasets": datasets.UCI_MULTICLASS_DATASETS,
                "options": {
                    "min_test_split": "number",
                    "max_train_instances": "integer",
                    "standardize": "boolean",
                    "min_class_support": "integer",
                },
            },
        ]

    def ingest_quapy(
        self,
        session: Session,
        *,
        actor: ActorContext,
        project_id: str,
        source_id: str,
        dataset_name: str,
        options: dict[str, Any],
    ) -> DatasetVersion:
        project = self._projects._project_for_edit(session, actor, project_id)
        source = next((item for item in self.quapy_sources() if item["id"] == source_id), None)
        if source is None or dataset_name not in source["datasets"]:
            raise ValueError("Unknown QuaPy dataset source or dataset name.")
        normalized = _normalize_options(source["options"], options)
        data = _load_quapy(source_id, dataset_name, normalized)
        train, test = data.training, data.test
        classes = [str(item) for item in train.classes_]
        schema = {
            "columns": _quapy_columns(train.instances),
            "splits": {"training_rows": len(train), "test_rows": len(test)},
            "representation": _quapy_representation(train.instances),
            "n_features": _quapy_feature_count(train.instances),
            "sparse": _is_sparse(train.instances),
        }
        materialization = self._artifacts.create(
            session,
            group_id=project.group_id,
            kind="quapy-materialization",
            media_type="application/vnd.quapylab.quapy-materialization+pickle",
            content=pickle.dumps(data, protocol=pickle.HIGHEST_PROTOCOL),
            serialization={"format": "pickle", "trusted_producer": "quapy-loader"},
        )
        dataset = Dataset(
            project_id=project.id,
            name=_quapy_dataset_display_name(source_id, dataset_name, normalized),
            is_labelled=True,
        )
        session.add(dataset)
        session.flush()
        version = DatasetVersion(
            dataset_id=dataset.id,
            schema=schema,
            row_count=len(train) + len(test),
            classes=classes,
            source={
                "provider": "quapy",
                "quapy_version": __import__("quapy").__version__,
                "loader": source_id,
                "dataset": dataset_name,
                "options": normalized,
                "representation": _quapy_representation(train.instances),
                "artifact_id": materialization.id,
            },
            artifact_hashes=[materialization.sha256],
            ingestion_report={
                "preview": [],
                "splits": {"training_rows": len(train), "test_rows": len(test)},
                "class_distribution": _collection_distribution(train, test, classes),
            },
        )
        session.add(version)
        session.flush()
        dataset.current_version_id = version.id
        return version

    def list_datasets(
        self, session: Session, *, actor: ActorContext, project_id: str
    ) -> list[Dataset]:
        self._projects.get_project(session, actor=actor, project_id=project_id)
        return list(
            session.scalars(
                select(Dataset)
                .where(Dataset.project_id == project_id, Dataset.deleted_at.is_(None))
                .order_by(Dataset.name)
            )
        )

    def get_version(
        self, session: Session, *, actor: ActorContext, version_id: str
    ) -> DatasetVersion:
        version = session.get(DatasetVersion, version_id)
        if version is None:
            raise AuthorizationError("Resource not found.")
        dataset = session.get(Dataset, version.dataset_id)
        if dataset is None or dataset.deleted_at is not None:
            raise AuthorizationError("Resource not found.")
        self._projects.get_project(session, actor=actor, project_id=dataset.project_id)
        return version

    def delete(self, session: Session, *, actor: ActorContext, dataset_id: str) -> None:
        dataset = session.get(Dataset, dataset_id)
        if dataset is None or dataset.deleted_at is not None:
            raise AuthorizationError("Resource not found.")
        self._projects._project_for_edit(session, actor, dataset.project_id)
        dataset.deleted_at = datetime.now(UTC)


def _analyze_content(
    filename: str, content: bytes, parse_options: dict[str, Any] | None
) -> tuple[ParseOptions, ParsedTable, list[ColumnInfo]]:
    if not filename.lower().endswith((".csv", ".tsv", ".txt")):
        raise ValueError("Dataset files must be CSV or TSV.")
    options = ParseOptions.from_json(parse_options, base=detect_options(content, filename))
    table = parse_table(content, options)
    return options, table, infer_columns(table, options)


def _row_dict(columns: list[str], row: list[str | None]) -> dict[str, str]:
    values = zip(columns, row, strict=True)
    return {name: (value if value is not None else "") for name, value in values}


def _class_distribution(table: ParsedTable, label_column: str | None) -> dict[str, int]:
    if label_column is None:
        return {}
    index = table.columns.index(label_column)
    counts: dict[str, int] = {}
    for row in table.rows:
        value = row[index]
        if value is not None:
            counts[value] = counts.get(value, 0) + 1
    return dict(sorted(counts.items()))


def _normalize_options(schema: dict[str, str], options: dict[str, Any]) -> dict[str, Any]:
    if set(options) - set(schema):
        raise ValueError("Unsupported option for this QuaPy dataset source.")
    normalized = dict(options)
    split_key = "test_split" if "test_split" in schema else "min_test_split"
    if split_key in schema:
        normalized.setdefault(split_key, 0.3)
        if not isinstance(normalized[split_key], (int, float)) or not 0 < normalized[split_key] < 1:
            raise ValueError(f"{split_key} must be a number strictly between zero and one.")
    for key, kind in schema.items():
        if kind == "boolean" and key in normalized and not isinstance(normalized[key], bool):
            raise ValueError(f"{key} must be a boolean.")
        if kind.startswith("integer") and key in normalized and normalized[key] is not None:
            if not isinstance(normalized[key], int) or isinstance(normalized[key], bool):
                raise ValueError(f"{key} must be an integer.")
    return normalized


def _load_quapy(source_id: str, dataset_name: str, options: dict[str, Any]) -> Any:
    from quapy.data import datasets

    if source_id == "reviews":
        return datasets.fetch_reviews(dataset_name, **options)
    if source_id == "twitter":
        return datasets.fetch_twitter(dataset_name, **options)
    if source_id == "uci_binary":
        return datasets.fetch_UCIBinaryDataset(dataset_name, **options)
    return datasets.fetch_UCIMulticlassDataset(dataset_name, **options)


def _quapy_dataset_display_name(source_id: str, dataset_name: str, options: dict[str, Any]) -> str:
    """Keep source variants distinguishable in project-level dataset selectors."""
    if not options:
        return f"{dataset_name} · {source_id}"
    rendered_options = ", ".join(f"{key}={options[key]!r}" for key in sorted(options))
    return f"{dataset_name} · {source_id} · {rendered_options}"


def _quapy_columns(instances: Any) -> list[dict[str, Any]]:
    """Describe the columns of a QuaPy dataset.

    Text corpora have one document column.  Numeric matrices have no meaningful columns (QuaPy
    does not name them), so none are invented: ``n_features`` in the schema carries the width.
    """
    if _quapy_representation(instances) == "text":
        return [
            {
                "name": "document",
                "type": "string",
                "nullable": False,
                "missing": 0,
                "role": "text",
            }
        ]
    return []


def _quapy_representation(instances: Any) -> str:
    shape = getattr(instances, "shape", None)
    return "precomputed_matrix" if shape is not None and len(shape) > 1 else "text"


def _quapy_feature_count(instances: Any) -> int | None:
    shape = getattr(instances, "shape", None)
    return int(shape[1]) if shape is not None and len(shape) > 1 else None


def _is_sparse(instances: Any) -> bool:
    return hasattr(instances, "tocsr")


def _collection_distribution(train: Any, test: Any, classes: list[str]) -> dict[str, Any]:
    """Class counts of the upstream training and test partitions, by class name."""
    return {
        "training": dict(zip(classes, (int(count) for count in train.counts()), strict=True)),
        "test": dict(zip(classes, (int(count) for count in test.counts()), strict=True)),
    }
