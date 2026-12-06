import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { roleProblems } from "../DatasetImport";
import { datasetFieldApplies } from "../Inspector";
import { useDialogs } from "../Dialogs";
import { EMPTY_SIGNATURE, signatureOf } from "../graphFlow";
import { describeArtifact } from "../artifacts";
import { Menu, MenuItem } from "../Menu";
import { ModelLibrary } from "../ModelLibrary";
import { RunPanel } from "../RunPanels";
import { ThemeSwitcher } from "../theme";
import type { NodeRun, Run, SavedModel } from "../editorTypes";

const run = (over: Partial<Run> = {}): Run => ({
  id: "r1",
  status: "succeeded",
  workflow_revision_id: "rev",
  seed: 0,
  error_summary: null,
  requested_at: "2026-01-01T00:00:00Z",
  cancelled_at: null,
  ...over,
});
const node = (over: Partial<NodeRun> = {}): NodeRun => ({
  id: "n1",
  node_id: "evaluation-1",
  node_type: "evaluation",
  state: "succeeded",
  logs: [{ timestamp: "t", level: "info", event: "done", message: "finished ok" }],
  error: null,
  output_artifact_ids: ["a1"],
  outputs: [{ id: "a1", kind: "evaluation-result", media_type: "application/vnd.quapylab.evaluation-result+json", size_bytes: 2048 }],
  ...over,
});
function panel(over: Partial<Parameters<typeof RunPanel>[0]> = {}) {
  const props = {
    run: run(),
    history: [run(), run({ id: "r0", seed: 7, status: "failed" })],
    nodes: [node()],
    editable: true,
    choose: vi.fn(),
    cancel: vi.fn(),
    download: vi.fn(),
    viewComparison: vi.fn(),
    close: vi.fn(),
    loadMore: vi.fn(),
    ...over,
  };
  render(<RunPanel {...props} />);
  return props;
}

describe("RunPanel", () => {
  it("restores a run from history", async () => {
    const props = panel();
    await userEvent.selectOptions(screen.getByLabelText("Selected run"), "r0");
    expect(props.choose).toHaveBeenCalledWith(props.history[1]);
  });

  it("offers cancellation only while a run is active and editable", async () => {
    const active = panel({ run: run({ status: "running" }) });
    await userEvent.click(screen.getByRole("button", { name: "Cancel run" }));
    expect(active.cancel).toHaveBeenCalled();
  });

  it("hides cancel for finished runs", () => {
    panel();
    expect(screen.queryByRole("button", { name: /cancel run/i })).toBeNull();
  });

  it("hides cancel from viewers even while running", () => {
    panel({ run: run({ status: "running" }), editable: false });
    expect(screen.queryByRole("button", { name: /cancel run/i })).toBeNull();
  });

  it("downloads artifacts, with CSV export for evaluations", async () => {
    const props = panel();
    expect(screen.getByText("Evaluation result")).toBeInTheDocument();
    expect(screen.getByText("JSON · 2.0 KB")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Download JSON" }));
    expect(props.download).toHaveBeenCalledWith("a1", false);
    await userEvent.click(screen.getByRole("button", { name: "Export CSV" }));
    expect(props.download).toHaveBeenCalledWith("a1", true);
  });

  it("opens the comparison view only for comparison nodes", async () => {
    const props = panel({
      nodes: [
        node({
          node_type: "evaluation_comparison",
          node_id: "cmp",
          outputs: [{ id: "a1", kind: "evaluation-comparison", media_type: "application/vnd.quapylab.evaluation-comparison+json", size_bytes: 10 }],
        }),
      ],
    });
    await userEvent.click(screen.getByRole("button", { name: "View comparison" }));
    expect(props.viewComparison).toHaveBeenCalledWith("a1");
  });

  it("keeps intermediate outputs folded and labels pickles with a warning", async () => {
    panel({
      nodes: [
        node({
          node_type: "fit_quantifier",
          node_id: "fit",
          outputs: [{ id: "q1", kind: "quapy-quantifier", media_type: "application/vnd.quapylab.quapy-quantifier+pickle", size_bytes: 3 * 1024 * 1024 }],
        }),
      ],
    });
    expect(screen.getByText("Intermediate outputs (1)")).toBeInTheDocument();
    const button = screen.getByRole("button", { name: "Download pickle" });
    expect(button).toHaveAttribute("title", expect.stringMatching(/only load files you produced/));
    expect(screen.queryByRole("button", { name: "Export CSV" })).toBeNull();
    expect(screen.getByText("pickle · 3.0 MB")).toBeInTheDocument();
  });

  it("offers older runs only when more history exists", async () => {
    const more = panel({ hasMore: true });
    await userEvent.click(screen.getByRole("button", { name: "Load older runs" }));
    expect(more.loadMore).toHaveBeenCalled();
  });

  it("hides the older-runs button on the last page", () => {
    panel({ hasMore: false });
    expect(screen.queryByRole("button", { name: "Load older runs" })).toBeNull();
  });

  it("shows run and node errors", () => {
    panel({ run: run({ status: "failed", error_summary: "boom" }), nodes: [node({ state: "failed", error: { message: "bad node" } })] });
    expect(screen.getByText("boom")).toBeInTheDocument();
    expect(screen.getByText("bad node")).toBeInTheDocument();
  });
});

describe("Menu", () => {
  it("opens, runs an action and closes", async () => {
    const onSelect = vi.fn();
    render(
      <Menu label="Data">
        <MenuItem onSelect={onSelect}>Do it</MenuItem>
      </Menu>,
    );
    const trigger = screen.getByRole("button", { name: "Data" });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    await userEvent.click(screen.getByRole("menuitem", { name: "Do it" }));
    expect(onSelect).toHaveBeenCalled();
    expect(trigger).toHaveAttribute("aria-expanded", "false");
  });

  it("closes on Escape", async () => {
    render(<Menu label="M"><MenuItem onSelect={() => {}}>x</MenuItem></Menu>);
    const trigger = screen.getByRole("button", { name: "M" });
    await userEvent.click(trigger);
    await userEvent.keyboard("{Escape}");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
  });
});

describe("ThemeSwitcher", () => {
  it("applies and persists the chosen theme", async () => {
    window.localStorage.clear();
    render(<ThemeSwitcher />);
    await userEvent.click(screen.getByRole("radio", { name: "Dark" }));
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(window.localStorage.getItem("quapylab.theme")).toBe("dark");
    await userEvent.click(screen.getByRole("radio", { name: "System" }));
    expect(document.documentElement.dataset.theme).toBeUndefined();
  });
});

describe("roleProblems", () => {
  const col = (name: string, type: string, role: "label" | "feature" | "categorical" | "text" | "ignore") => ({ name, type, role });

  it("accepts a labelled numeric dataset", () => {
    expect(roleProblems([col("x", "number", "feature"), col("y", "string", "label")])).toEqual([]);
  });

  it("flags text mixed with features, string features and multiple labels", () => {
    const problems = roleProblems([col("a", "string", "feature"), col("b", "string", "text"), col("c", "number", "feature"), col("d", "string", "label"), col("e", "string", "label")]);
    expect(problems.join(" ")).toMatch(/Only one column can be the label/);
    expect(problems.join(" ")).toMatch(/either text/);
    expect(problems.join(" ")).toMatch(/“a” contains text/);
  });

  it("allows categorical string columns as features but not next to a text column", () => {
    expect(roleProblems([col("a", "string", "categorical"), col("y", "string", "label")])).toEqual([]);
    expect(roleProblems([col("a", "string", "categorical"), col("t", "string", "text"), col("y", "string", "label")]).join(" ")).toMatch(/either text/);
  });

  it("notes, without blocking, that a dataset has no label", () => {
    expect(roleProblems([col("x", "number", "feature")])).toEqual([expect.stringMatching(/^No label/)]);
  });
});

describe("datasetFieldApplies", () => {
  it("offers no column mapping for QuaPy datasets, whatever their representation", () => {
    for (const field of ["label_column", "text_column", "feature_columns", "representation"])
      expect(datasetFieldApplies(field, "text", true)).toBe(false);
    expect(datasetFieldApplies("dataset_version_id", "text", true)).toBe(true);
  });

  it("keeps the label and text columns for imported text files", () => {
    expect(datasetFieldApplies("label_column", "text")).toBe(true);
    expect(datasetFieldApplies("text_column", "text")).toBe(true);
    expect(datasetFieldApplies("feature_columns", "text")).toBe(false);
  });
});

function Harness({ onResult }: { onResult: (value: unknown) => void }) {
  const { askName, askConfirm, dialog } = useDialogs();
  return (
    <>
      <button onClick={() => void askName("Rename workflow", "Old name", "Rename").then(onResult)}>ask name</button>
      <button onClick={() => void askConfirm("Delete it", "Really?", "Delete", true).then(onResult)}>ask confirm</button>
      {dialog}
    </>
  );
}

describe("dialogs", () => {
  it("returns the trimmed name, focusing and preselecting the current one", async () => {
    const onResult = vi.fn();
    render(<Harness onResult={onResult} />);
    await userEvent.click(screen.getByRole("button", { name: "ask name" }));
    const input = screen.getByLabelText("Name");
    expect(input).toHaveFocus();
    await userEvent.keyboard("  New name {Enter}");
    expect(onResult).toHaveBeenCalledWith("New name");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("resolves null on cancel and Escape, and refuses an empty name", async () => {
    const onResult = vi.fn();
    render(<Harness onResult={onResult} />);
    await userEvent.click(screen.getByRole("button", { name: "ask name" }));
    await userEvent.clear(screen.getByLabelText("Name"));
    expect(screen.getByRole("button", { name: "Rename" })).toBeDisabled();
    await userEvent.keyboard("{Escape}");
    expect(onResult).toHaveBeenLastCalledWith(null);
    await userEvent.click(screen.getByRole("button", { name: "ask name" }));
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onResult).toHaveBeenCalledTimes(2);
    expect(onResult).toHaveBeenLastCalledWith(null);
  });

  it("asks for confirmation as an alert dialog and returns the choice", async () => {
    const onResult = vi.fn();
    render(<Harness onResult={onResult} />);
    await userEvent.click(screen.getByRole("button", { name: "ask confirm" }));
    expect(screen.getByRole("alertdialog", { name: "Delete it" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(onResult).toHaveBeenCalledWith(true);
    await userEvent.click(screen.getByRole("button", { name: "ask confirm" }));
    await userEvent.keyboard("{Escape}");
    expect(onResult).toHaveBeenLastCalledWith(false);
  });

  it("keeps Tab focus inside the dialog and restores focus afterwards", async () => {
    render(<Harness onResult={() => undefined} />);
    const opener = screen.getByRole("button", { name: "ask confirm" });
    await userEvent.click(opener);
    const dialog = screen.getByRole("alertdialog");
    for (let step = 0; step < 5; step++) {
      await userEvent.tab();
      expect(dialog.contains(document.activeElement)).toBe(true);
    }
    await userEvent.keyboard("{Escape}");
    expect(opener).toHaveFocus();
  });
});

describe("signatureOf", () => {
  const node = (config: Record<string, unknown>, x = 0) =>
    ({ id: "n", type: "lab", position: { x, y: 0 }, data: { label: "L", nodeType: "split", version: 1, config, inputs: [], outputs: [] } }) as never;

  it("treats an empty canvas as the clean baseline", () => {
    expect(signatureOf([], [])).toBe(EMPTY_SIGNATURE);
  });

  it("ignores config key order and sub-pixel movement but notices real edits", () => {
    const base = signatureOf([node({ a: 1, b: 2 })], []);
    expect(signatureOf([node({ b: 2, a: 1 })], [])).toBe(base);
    expect(signatureOf([node({ a: 1, b: 2 }, 0.3)], [])).toBe(base);
    expect(signatureOf([node({ a: 1, b: 3 })], [])).not.toBe(base);
    expect(signatureOf([node({ a: 1, b: 2 }, 40)], [])).not.toBe(base);
  });
});

const savedModel = (over: Partial<SavedModel> = {}): SavedModel => ({
  id: "m1",
  name: "Churn ACC",
  version: 2,
  artifact_id: "a9",
  producing_run_id: "r1",
  classes: ["no", "yes"],
  created_at: "2026-12-01T10:00:00Z",
  manifest: { method: "acc", preprocessors: ["categorical_encoder", "preprocessing"], datasets: [{ dataset: "churn", version_id: "v1" }] },
  ...over,
});

describe("ModelLibrary", () => {
  it("groups versions by name and describes what each model needs", () => {
    render(<ModelLibrary models={[savedModel(), savedModel({ id: "m0", version: 1 }), savedModel({ id: "m2", name: "Other", version: 1 })]} editable remove={vi.fn()} close={vi.fn()} />);
    expect(screen.getByText("Saved models (3)")).toBeInTheDocument();
    expect(screen.getAllByText("Churn ACC")).toHaveLength(1);
    expect(screen.getAllByText(/ACC · 2 preprocessing steps · 2 classes/)).toHaveLength(3);
    expect(screen.getAllByText("Preprocessing: categorical encoder → preprocessing")).toHaveLength(3);
    expect(screen.getAllByText("Trained on churn")).toHaveLength(3);
  });

  it("deletes a specific version, hides deletion from viewers and filters by name", async () => {
    const remove = vi.fn();
    const { rerender } = render(<ModelLibrary models={[savedModel(), savedModel({ id: "m2", name: "Other", version: 1 })]} editable remove={remove} close={vi.fn()} />);
    await userEvent.click(screen.getByRole("button", { name: "Delete Churn ACC version 2" }));
    expect(remove).toHaveBeenCalledWith(expect.objectContaining({ id: "m1" }));
    await userEvent.type(screen.getByLabelText("Filter models"), "oth");
    expect(screen.queryByText("Churn ACC")).toBeNull();
    rerender(<ModelLibrary models={[savedModel()]} editable={false} remove={remove} close={vi.fn()} />);
    expect(screen.queryByRole("button", { name: /delete/i })).toBeNull();
  });

  it("explains how to get a first model when the library is empty", () => {
    render(<ModelLibrary models={[]} editable remove={vi.fn()} close={vi.fn()} />);
    expect(screen.getByText(/Add a Save model node/)).toBeInTheDocument();
  });
});

describe("describeArtifact for models and preprocessors", () => {
  it("presents a model package as a primary result and a fitted preprocessor as plumbing", () => {
    const pickle = (kind: string) => describeArtifact({ id: "x", kind, media_type: `application/vnd.quapylab.${kind}+pickle`, size_bytes: 10 });
    expect(pickle("model-package")).toMatchObject({ title: "Saved model", primary: true });
    expect(pickle("fitted-tabular-transformer")).toMatchObject({ title: "Fitted preprocessor", primary: false });
  });

  it("offers a prevalence prediction as JSON and CSV", () => {
    const view = describeArtifact({ id: "p1", kind: "prevalence-prediction", media_type: "application/vnd.quapylab.prevalence-prediction+json", size_bytes: 300 });
    expect(view).toMatchObject({ title: "Prevalence prediction", primary: true });
    expect(view.actions.map((action) => action.label)).toEqual(["View", "Download JSON", "Export CSV"]);
  });
});
