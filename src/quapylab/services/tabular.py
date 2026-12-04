"""Parsing, type inference and role suggestion for delimited tabular sources.

One implementation is shared by ingestion (which stores the parse options with the dataset
version), run-time materialization (which must read the bytes exactly the same way), and the
import preview.  Values are decoded once into ``str | None``; ``None`` means missing.
"""

from __future__ import annotations

import csv
import io
import re
from dataclasses import asdict, dataclass, field
from typing import Any

DEFAULT_MISSING_VALUES = ("", "NA", "N/A", "NaN", "nan", "null", "NULL")
SUPPORTED_ENCODINGS = ("utf-8", "utf-8-sig", "utf-16", "latin-1", "cp1252")
SUPPORTED_DELIMITERS = {",": "comma", ";": "semicolon", "\t": "tab", "|": "pipe"}
ROLES = ("label", "feature", "categorical", "text", "ignore")
COLUMN_TYPES = ("integer", "number", "boolean", "string")
_LABEL_NAMES = {"label", "labels", "class", "target", "y", "category", "sentiment", "outcome"}
_ID_NAMES = {"id", "index", "idx", "uuid", "key", "row", "rownames"}
_TRUE = {"true", "yes", "t"}
_FALSE = {"false", "no", "f"}
_BOOLEANS = _TRUE | _FALSE
_MAX_CATEGORIES = 30


@dataclass(frozen=True, slots=True)
class ParseOptions:
    encoding: str = "utf-8-sig"
    delimiter: str = ","
    decimal: str = "."
    has_header: bool = True
    missing_values: tuple[str, ...] = DEFAULT_MISSING_VALUES

    def to_json(self) -> dict[str, Any]:
        result = asdict(self)
        result["missing_values"] = list(self.missing_values)
        return result

    @classmethod
    def from_json(
        cls, raw: dict[str, Any] | None, *, base: ParseOptions | None = None
    ) -> ParseOptions:
        """Validate user-supplied options, falling back to ``base`` for omitted keys."""
        base = base or cls()
        raw = raw or {}
        unknown = set(raw) - {"encoding", "delimiter", "decimal", "has_header", "missing_values"}
        if unknown:
            raise ValueError(f"Unsupported parse options: {', '.join(sorted(unknown))}.")
        encoding = raw.get("encoding", base.encoding)
        if encoding not in SUPPORTED_ENCODINGS:
            raise ValueError(f"encoding must be one of: {', '.join(SUPPORTED_ENCODINGS)}.")
        delimiter = raw.get("delimiter", base.delimiter)
        if delimiter not in SUPPORTED_DELIMITERS:
            raise ValueError("delimiter must be a comma, semicolon, tab, or pipe.")
        decimal = raw.get("decimal", base.decimal)
        if decimal not in {".", ","}:
            raise ValueError("decimal must be '.' or ','.")
        if decimal == delimiter:
            raise ValueError("The decimal separator cannot equal the delimiter.")
        has_header = raw.get("has_header", base.has_header)
        if not isinstance(has_header, bool):
            raise ValueError("has_header must be a boolean.")
        missing = raw.get("missing_values", list(base.missing_values))
        if not isinstance(missing, (list, tuple)) or not all(isinstance(m, str) for m in missing):
            raise ValueError("missing_values must be a list of strings.")
        return cls(encoding, delimiter, decimal, has_header, tuple(missing))


@dataclass(slots=True)
class ColumnInfo:
    name: str
    type: str
    nullable: bool
    missing: int
    distinct: int
    examples: list[str] = field(default_factory=list)
    role: str = "feature"

    def to_json(self) -> dict[str, Any]:
        return asdict(self)


@dataclass(slots=True)
class ParsedTable:
    columns: list[str]
    rows: list[list[str | None]]


def detect_options(content: bytes, filename: str) -> ParseOptions:
    """Guess encoding, delimiter and decimal separator from a file's leading bytes."""
    encoding = "utf-8-sig"
    if content.startswith((b"\xff\xfe", b"\xfe\xff")):
        encoding = "utf-16"
    else:
        try:
            content.decode("utf-8")
        except UnicodeDecodeError:
            encoding = "cp1252"
    text = content[:65536].decode(encoding, errors="replace")
    lines = [line for line in text.splitlines() if line.strip()][:50]
    delimiter = "\t" if filename.lower().endswith(".tsv") else ","
    if lines:
        counts = {
            candidate: [line.count(candidate) for line in lines]
            for candidate in SUPPORTED_DELIMITERS
        }
        # The delimiter is the candidate that appears a constant, non-zero number of times.
        scored = [
            (candidate, values[0])
            for candidate, values in counts.items()
            if values[0] > 0 and len(set(values)) == 1
        ]
        if scored:
            delimiter = max(scored, key=lambda item: (item[1], item[0] == delimiter))[0]
        elif filename.lower().endswith(".tsv"):
            delimiter = "\t"
    decimal = "."
    if delimiter != ",":
        sample = "\n".join(lines[1:])
        comma_numbers = len(re.findall(r"(?<![\w.])-?\d+,\d+(?![\w,])", sample))
        dot_numbers = len(re.findall(r"(?<![\w.])-?\d+\.\d+(?![\w.])", sample))
        if comma_numbers > dot_numbers:
            decimal = ","
    return ParseOptions(encoding=encoding, delimiter=delimiter, decimal=decimal)


def parse_table(content: bytes, options: ParseOptions) -> ParsedTable:
    try:
        text = content.decode(options.encoding)
    except UnicodeDecodeError as error:
        raise ValueError(f"The file is not valid {options.encoding} text.") from error
    reader = csv.reader(io.StringIO(text, newline=""), delimiter=options.delimiter)
    raw_rows = [row for row in reader if row and any(cell.strip() for cell in row)]
    if not raw_rows:
        raise ValueError("The file contains no data.")
    if options.has_header:
        header = [cell.strip() for cell in raw_rows[0]]
        body = raw_rows[1:]
    else:
        header = [f"column_{index + 1}" for index in range(len(raw_rows[0]))]
        body = raw_rows
    if any(not name for name in header):
        raise ValueError("Dataset must contain a header row with non-empty column names.")
    if len(set(header)) != len(header):
        raise ValueError("Dataset column names must be unique.")
    missing = set(options.missing_values)
    rows: list[list[str | None]] = []
    for number, row in enumerate(body, start=2 if options.has_header else 1):
        if len(row) != len(header):
            raise ValueError(
                f"Line {number} has {len(row)} fields but the header has {len(header)}; "
                "check the delimiter."
            )
        rows.append([None if cell in missing or cell.strip() in missing else cell for cell in row])
    if not rows:
        raise ValueError("Dataset must contain at least one data row.")
    return ParsedTable(header, rows)


def to_number(value: str, decimal: str) -> float:
    return float(value.replace(decimal, ".") if decimal != "." else value)


def to_feature(value: str, decimal: str) -> float:
    """Convert a cell of a numeric or boolean column to a model input."""
    lowered = value.strip().lower()
    if lowered in _TRUE:
        return 1.0
    if lowered in _FALSE:
        return 0.0
    return to_number(value, decimal)


def _kind(values: list[str], decimal: str) -> str:
    if not values:
        return "string"
    if all(_is_int(value) for value in values):
        return "integer"
    if all(_is_number(value, decimal) for value in values):
        return "number"
    if all(value.strip().lower() in _BOOLEANS for value in values):
        return "boolean"
    return "string"


def _is_int(value: str) -> bool:
    try:
        int(value)
        return True
    except ValueError:
        return False


def _is_number(value: str, decimal: str) -> bool:
    try:
        to_number(value, decimal)
        return True
    except ValueError:
        return False


def infer_columns(table: ParsedTable, options: ParseOptions) -> list[ColumnInfo]:
    infos: list[ColumnInfo] = []
    for index, name in enumerate(table.columns):
        values = [row[index] for row in table.rows if row[index] is not None]
        distinct = len(set(values))
        infos.append(
            ColumnInfo(
                name=name,
                type=_kind([value for value in values if value is not None], options.decimal),
                nullable=len(values) != len(table.rows),
                missing=len(table.rows) - len(values),
                distinct=distinct,
                examples=list(dict.fromkeys(value for value in values if value is not None))[:3],
            )
        )
    suggest_roles(infos, len(table.rows))
    return infos


def suggest_roles(columns: list[ColumnInfo], row_count: int) -> str | None:
    """Assign a plausible role to each column; returns the suggested label column name."""
    label: ColumnInfo | None = None
    for info in columns:
        if info.name.strip().lower() in _LABEL_NAMES and 1 < info.distinct <= _MAX_CATEGORIES:
            label = info
            break
    if label is None and columns:
        last = columns[-1]
        if 1 < last.distinct <= min(_MAX_CATEGORIES, max(2, row_count // 2)):
            label = last
    for info in columns:
        lowered = info.name.strip().lower()
        if info is label:
            info.role = "label"
        elif info.distinct <= 1 or lowered in _ID_NAMES or _looks_like_identifier(info, row_count):
            info.role = "ignore"
        elif info.type in {"integer", "number", "boolean"}:
            info.role = "feature"
        else:
            average = sum(len(example) for example in info.examples) / max(1, len(info.examples))
            if average >= 40:
                info.role = "text"
            else:
                info.role = "categorical" if info.distinct <= _MAX_CATEGORIES else "ignore"
    # A dataset is either numeric (tabular) or text.  Numeric columns win when both are present:
    # free-text columns are then ignored (the user can still switch to a text dataset).
    texts = [info for info in columns if info.role == "text"]
    has_features = any(info.role in {"feature", "categorical"} for info in columns)
    for info in texts:
        if has_features or info is not texts[0]:
            info.role = "ignore"
    return label.name if label else None


def _looks_like_identifier(info: ColumnInfo, row_count: int) -> bool:
    unique = row_count > 1 and info.distinct == row_count
    return unique and info.type in {"integer", "string"} and info.name.lower().endswith("id")


def validate_roles(columns: list[ColumnInfo]) -> tuple[str | None, str]:
    """Check a role assignment and return ``(label_column, representation)``."""
    for info in columns:
        if info.role not in ROLES:
            raise ValueError(f"Column {info.name!r} has an unknown role {info.role!r}.")
        if info.role == "feature" and info.type == "string":
            raise ValueError(
                f"Column {info.name!r} contains text and cannot be a numeric feature; "
                "mark it as text or ignore it."
            )
    labels = [info.name for info in columns if info.role == "label"]
    if len(labels) > 1:
        raise ValueError("At most one column can have the label role.")
    texts = [info for info in columns if info.role == "text"]
    if len(texts) > 1:
        raise ValueError("At most one column can have the text role.")
    features = [info for info in columns if info.role in {"feature", "categorical"}]
    if texts and features:
        raise ValueError("A dataset is either text (one text column) or tabular (features).")
    return (labels[0] if labels else None), ("text" if texts else "tabular")
