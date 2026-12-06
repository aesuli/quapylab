import { describe, expect, it } from "vitest";
import fixture from "../../../tests/fixtures/variable_ports.json";
import { inputsFor } from "../editorApi";
import type { Definition } from "../editorTypes";

// The same cases drive tests/test_variable_ports.py: the editor and the server must derive identical ports.
const definition = {
  type: "probe",
  version: 1,
  title: "Probe",
  category: "output",
  inputs: fixture.definition.inputs,
  outputs: [],
  config_schema: {},
  capabilities: { variable_inputs: fixture.definition.variable_inputs },
} as unknown as Definition;

describe("inputsFor", () => {
  it.each(fixture.cases)("matches the server for $config", ({ config, ports }) => {
    expect(inputsFor(definition, config).map((port) => [port.name, port.required])).toEqual(ports);
  });
});
