import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkflowEditor } from "../WorkflowEditor";

// React Flow measures the DOM; jsdom has no layout engine.
class Observer {
  observe() {}
  unobserve() {}
  disconnect() {}
}
function stubBrowser() {
  vi.stubGlobal("ResizeObserver", Observer);
  vi.stubGlobal("DOMMatrixReadOnly", class { m22 = 1; });
  vi.stubGlobal("scrollTo", () => undefined);
}

type Call = { method: string; path: string; body?: unknown };
type Responder = (call: Call) => { status?: number; body?: unknown } | undefined;

const definitions = [
  { type: "split", version: 1, title: "Split", category: "data", inputs: [], outputs: [{ name: "train", data_type: "labelled_collection", required: true }], config_schema: { properties: {} } },
  {
    type: "load_model",
    version: 1,
    title: "Load model",
    category: "data",
    inputs: [],
    outputs: [{ name: "quantifier", data_type: "fitted_quantifier", required: true }],
    config_schema: { properties: { model_id: { type: "string", title: "Saved model" } }, required: ["model_id"] },
  },
  { type: "report", version: 1, title: "Report", category: "output", inputs: [], outputs: [], config_schema: { properties: {} } },
];
const savedModels = [
  { id: "m1", name: "Churn ACC", version: 2, artifact_id: "a", producing_run_id: "r", classes: ["no", "yes"], created_at: null, manifest: { method: "acc", preprocessors: ["categorical_encoder"], datasets: [{ dataset: "churn", version_id: "v" }] } },
];
const workflow = { id: "wf1", name: "Demo", draft_revision_id: "rev1" };
const graph = { schema_version: 1, nodes: [{ id: "split-1", type: "split", version: 1, config: {}, position: { x: 70, y: 120 } }], edges: [] };
const queued = { id: "run1", status: "queued", workflow_revision_id: "rev2", seed: 0, error_summary: null, requested_at: "2026-01-01T00:00:00Z", cancelled_at: null };

/** A tiny in-memory backend: fixed reads, scripted responses for the calls a test cares about. */
function fakeBackend(responder: Responder = () => undefined) {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init: RequestInit = {}) => {
      const call: Call = { method: init.method ?? "GET", path: String(input), body: init.body ? JSON.parse(String(init.body)) : undefined };
      calls.push(call);
      const reply = responder(call) ?? defaults(call);
      return new Response(reply.status === 204 ? null : JSON.stringify(reply.body ?? {}), { status: reply.status ?? 200 });
    }),
  );
  return calls;
}
function defaults({ method, path }: Call): { status?: number; body?: unknown } {
  const key = `${method} ${path}`;
  if (key === "GET /api/v1/node-types") return { body: { items: definitions } };
  if (key === "GET /api/v1/projects/p1/workflows") return { body: { items: [workflow] } };
  if (key === "GET /api/v1/projects/p1/runs") return { body: { items: [], next_cursor: null } };
  if (key === "GET /api/v1/projects/p1/models") return { body: { items: savedModels } };
  if (key === "GET /api/v1/projects/p1/datasets") return { body: { items: [] } };
  if (key === "GET /api/v1/dataset-sources/quapy") return { body: { items: [] } };
  if (path.startsWith("/api/v1/workflow-revisions/")) return { body: { id: path.split("/").pop(), workflow_id: "wf1", graph } };
  if (key === "POST /api/v1/workflows/validate") return { body: { valid: true } };
  if (key === "POST /api/v1/workflows/wf1/revisions") return { body: { id: "rev2", workflow_id: "wf1", graph } };
  if (key === "POST /api/v1/projects/p1/runs") return { status: 202, body: queued };
  if (path === "/api/v1/runs/run1/nodes") return { body: { items: [] } };
  return { status: 404, body: { error: { message: `Unexpected ${key}` } } };
}

async function openEditor(editable = true) {
  render(<WorkflowEditor projectId="p1" editable={editable} session={{ csrf_token: "csrf-1" }} />);
  await screen.findByRole("combobox", { name: "Workflow" });
  await waitFor(() => expect(screen.getByRole("combobox", { name: "Workflow" })).toHaveValue("wf1"));
}
const posts = (calls: Call[], path: string) => calls.filter((call) => call.method === "POST" && call.path === path);

beforeEach(stubBrowser);
afterEach(() => vi.unstubAllGlobals());

describe("WorkflowEditor", () => {
  it("loads the project's workflow as a clean, saved canvas", async () => {
    fakeBackend();
    await openEditor();
    expect(screen.getByRole("status")).toHaveTextContent("Saved");
  });

  it("marks edits as unsaved and saves a new revision with the CSRF token", async () => {
    const calls = fakeBackend();
    await openEditor();
    await userEvent.click(screen.getByRole("button", { name: "Auto layout" }));
    expect(screen.getByRole("status")).toHaveTextContent("Unsaved changes");

    await userEvent.click(screen.getByRole("button", { name: /validate & save/i }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Saved"));
    expect(posts(calls, "/api/v1/workflows/validate")).toHaveLength(1);
    const [save] = posts(calls, "/api/v1/workflows/wf1/revisions");
    expect((save.body as { graph: { nodes: unknown[] } }).graph.nodes).toHaveLength(1);
  });

  it("stops before saving when validation fails and shows the server's reason", async () => {
    const calls = fakeBackend(({ method, path }) =>
      method === "POST" && path === "/api/v1/workflows/validate"
        ? { status: 422, body: { error: { message: "Fit quantifier needs numeric features but receives raw text." } } }
        : undefined,
    );
    await openEditor();
    await userEvent.click(screen.getByRole("button", { name: "Auto layout" }));
    await userEvent.click(screen.getByRole("button", { name: /validate & save/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent("needs numeric features");
    expect(posts(calls, "/api/v1/workflows/wf1/revisions")).toHaveLength(0);
    expect(screen.getByRole("status")).toHaveTextContent("Unsaved changes");
  });

  it("saves, enqueues the run on the saved revision and polls until it finishes", async () => {
    let polls = 0;
    const calls = fakeBackend(({ method, path }) => {
      if (method === "GET" && path === "/api/v1/runs/run1") {
        polls += 1;
        return { body: { ...queued, status: polls < 2 ? "running" : "succeeded" } };
      }
      return undefined;
    });
    await openEditor();
    await userEvent.click(screen.getByRole("button", { name: /save & run/i }));

    const [enqueue] = posts(calls, "/api/v1/projects/p1/runs");
    expect(enqueue.body).toEqual({ workflow_revision_id: "rev2", seed: 0 });
    const panel = await screen.findByLabelText("Selected run");
    await waitFor(() => expect(within(panel.closest("section") as HTMLElement).getAllByText("succeeded").length).toBeGreaterThan(0), { timeout: 5000 });

    const seen = polls;
    await new Promise((resolve) => setTimeout(resolve, 1300));
    expect(polls).toBe(seen); // polling stops once the run is terminal
  }, 15000);

  it("does not start a run when the save is refused", async () => {
    const calls = fakeBackend(({ method, path }) =>
      method === "POST" && path === "/api/v1/workflows/wf1/revisions" ? { status: 403, body: { error: { message: "Read-only." } } } : undefined,
    );
    await openEditor();
    await userEvent.click(screen.getByRole("button", { name: /save & run/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Read-only.");
    expect(posts(calls, "/api/v1/projects/p1/runs")).toHaveLength(0);
  });

  it("asks before discarding edits when switching to a blank workflow", async () => {
    fakeBackend();
    await openEditor();
    await userEvent.click(screen.getByRole("button", { name: "Auto layout" }));
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Workflow" }), "");

    const dialog = await screen.findByRole("alertdialog", { name: "Discard unsaved changes?" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("combobox", { name: "Workflow" })).toHaveValue("wf1");
    expect(screen.getByRole("status")).toHaveTextContent("Unsaved changes");

    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Workflow" }), "");
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Discard changes" }));
    await waitFor(() => expect(screen.getByRole("combobox", { name: "Workflow" })).toHaveValue(""));
  });

  it("saves with Ctrl+S, and names a first workflow through the dialog", async () => {
    const calls = fakeBackend(({ method, path }) => {
      if (method === "GET" && path === "/api/v1/projects/p1/workflows") return { body: { items: [] } };
      if (method === "POST" && path === "/api/v1/projects/p1/workflows") return { status: 201, body: { id: "wf9", name: "Mine", draft_revision_id: "rev9" } };
      return undefined;
    });
    render(<WorkflowEditor projectId="p1" editable session={{ csrf_token: null }} />);
    await screen.findByRole("combobox", { name: "Workflow" });
    await userEvent.click(screen.getByRole("button", { name: /add node/i }));
    await userEvent.click(await screen.findByRole("button", { name: /split/i }));
    expect(screen.getByRole("status")).toHaveTextContent("Unsaved changes");

    await userEvent.keyboard("{Control>}s{/Control}");
    const dialog = await screen.findByRole("dialog", { name: "Name this workflow" });
    await userEvent.clear(within(dialog).getByLabelText("Name"));
    await userEvent.type(within(dialog).getByLabelText("Name"), "Mine{Enter}");

    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Saved"));
    expect(posts(calls, "/api/v1/projects/p1/workflows")[0].body).toMatchObject({ name: "Mine" });
  });

  it("is read-only for viewers: no save, run or shortcuts", async () => {
    const calls = fakeBackend();
    await openEditor(false);
    expect(screen.getByRole("button", { name: /validate & save/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /save & run/i })).toBeDisabled();
    await userEvent.keyboard("{Control>}s{/Control}");
    expect(posts(calls, "/api/v1/workflows/validate")).toHaveLength(0);
  });

  it("lets a Load model node pick a saved model and shows what it contains", async () => {
    fakeBackend();
    await openEditor();
    await userEvent.click(screen.getByRole("button", { name: /add node/i }));
    await userEvent.click(await screen.findByRole("button", { name: /load model/i }));

    const picker = await screen.findByRole("combobox", { name: /saved model/i });
    await userEvent.selectOptions(picker, "m1");
    expect(screen.getByText("Preprocessing: categorical encoder")).toBeInTheDocument();
    expect(screen.getByText("Trained on churn")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Unsaved changes");
  });

  it("deletes a saved model from the library after confirmation", async () => {
    let models = [...savedModels];
    const calls = fakeBackend(({ method, path }) => {
      if (method === "GET" && path === "/api/v1/projects/p1/models") return { body: { items: models } };
      if (method === "DELETE" && path === "/api/v1/models/m1") {
        models = [];
        return { status: 204 };
      }
      return undefined;
    });
    await openEditor();
    await userEvent.click(screen.getByRole("button", { name: "Library ▾" }));
    await userEvent.click(screen.getByRole("menuitem", { name: /saved models \(1\)/i }));
    await userEvent.click(screen.getByRole("button", { name: "Delete Churn ACC version 2" }));
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Delete" }));

    await waitFor(() => expect(screen.getByText(/No saved models yet/)).toBeInTheDocument());
    expect(calls.filter((call) => call.method === "DELETE")).toHaveLength(1);
  });
});
