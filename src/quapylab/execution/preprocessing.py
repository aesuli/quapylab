"""Picklable containers shared by the workflow runtime and saved model packages.

Instances of these classes are pickled into trusted artifacts, so they live in an importable
module of their own rather than in ``__main__`` or a closure.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any


@dataclass(slots=True)
class PreprocessorChain:
    """Fitted preprocessors applied in order, as one preprocessor."""

    steps: list[Any]
    kinds: list[str] = field(default_factory=list)

    def transform(self, instances: Any) -> Any:
        for step in self.steps:
            instances = step.transform(instances)
        return instances


@dataclass(slots=True)
class ModelPackage:
    """A fitted quantifier together with the preprocessing needed to feed it raw data."""

    quantifier: Any
    preprocessor: PreprocessorChain | None
    method: str
    manifest: dict[str, Any]


@dataclass(slots=True)
class UnlabelledCollection:
    """Instances without labels, e.g. new data a saved model should make predictions for."""

    instances: Any
    feature_names: list[str] | None = None
    labels: None = None
    classes_: None = None
