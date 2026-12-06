"""Variable-input port derivation: the server and the editor must agree (see the frontend test)."""

import json
from pathlib import Path

import pytest

from quapylab.nodes.registry import NodeDefinition, PortDefinition, default_registry

FIXTURE = json.loads((Path(__file__).parent / "fixtures" / "variable_ports.json").read_text())


def _definition() -> NodeDefinition:
    spec = FIXTURE["definition"]
    return NodeDefinition(
        "probe",
        1,
        "Probe",
        "output",
        inputs=tuple(
            PortDefinition(item["name"], item["data_type"], item["required"])
            for item in spec["inputs"]
        ),
        capabilities={"variable_inputs": spec["variable_inputs"]},
    )


@pytest.mark.parametrize("case", FIXTURE["cases"], ids=lambda case: json.dumps(case["config"]))
def test_grouped_ports_follow_the_counts(case: dict) -> None:
    ports = _definition().inputs_for(case["config"])
    assert [[port.name, port.required] for port in ports] == case["ports"]


def test_growing_a_group_never_renames_existing_ports() -> None:
    before = [port.name for port in _definition().inputs_for({"datasets": 1, "methods": 2})]
    after = [port.name for port in _definition().inputs_for({"datasets": 2, "methods": 3})]
    assert set(before) <= set(after)


def test_evaluation_comparison_keeps_its_indexed_evaluation_ports() -> None:
    definition = default_registry().get("evaluation_comparison", 1)
    assert definition is not None
    assert [port.name for port in definition.inputs_for({"methods": 3})] == [
        "evaluation_1",
        "evaluation_2",
        "evaluation_3",
    ]
    # The public listing shows the default layout, which is what the editor starts from.
    public = definition.as_public_dict()
    assert [port["name"] for port in public["inputs"]] == [f"evaluation_{n}" for n in range(1, 5)]
