import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { Menu, MenuItem } from "../Menu";
import { RunPanel } from "../RunPanels";
import { ThemeSwitcher } from "../theme";
import type { NodeRun, Run } from "../editorTypes";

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
    await userEvent.click(screen.getByRole("button", { name: /download evaluation output 1/i }));
    expect(props.download).toHaveBeenCalledWith("a1", false);
    await userEvent.click(screen.getByRole("button", { name: "Export CSV" }));
    expect(props.download).toHaveBeenCalledWith("a1", true);
  });

  it("opens the comparison view only for comparison nodes", async () => {
    const props = panel({ nodes: [node({ node_type: "comparison", node_id: "cmp" })] });
    await userEvent.click(screen.getByRole("button", { name: "View comparison" }));
    expect(props.viewComparison).toHaveBeenCalledWith("a1");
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
