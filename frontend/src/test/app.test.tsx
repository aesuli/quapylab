import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../App";

class Observer {
  observe() {}
  unobserve() {}
  disconnect() {}
}

type Reply = { status?: number; body?: unknown };

function fakeServer(role: "owner" | "viewer", demo: (call: { path: string; init?: RequestInit }) => Reply) {
  const calls: { method: string; path: string }[] = [];
  const projects: { id: string; name: string; description: string; settings: object }[] = [];
  vi.stubGlobal("ResizeObserver", Observer);
  vi.stubGlobal("DOMMatrixReadOnly", class { m22 = 1; });
  vi.stubGlobal("scrollTo", () => undefined);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init: RequestInit = {}) => {
      const path = String(input);
      const method = init.method ?? "GET";
      calls.push({ method, path });
      const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
      if (path === "/api/v1/auth/session") return reply({ authenticated: true, deployment_mode: "desktop", user_id: "u1", active_group_id: "g1", csrf_token: null });
      if (path === "/api/v1/groups") return reply({ items: [{ id: "g1", name: "Personal", slug: "personal", type: "personal", role }] });
      if (method === "POST" && path === "/api/v1/groups/g1/projects/demo") {
        const result = demo({ path, init });
        if (result.status && result.status >= 400) return reply(result.body, result.status);
        projects.push(result.body as (typeof projects)[number]);
        return reply(result.body, 201);
      }
      if (path === "/api/v1/groups/g1/projects") return reply({ items: projects });
      // The editor behind a selected project asks for many things; none matter here.
      return reply({ items: [], next_cursor: null });
    }),
  );
  return calls;
}

const demoProject = { id: "p-demo", name: "QuaPy Lab demo", description: "", settings: {} };

beforeEach(() => localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

describe("App demo project", () => {
  it("creates the demo project from the New menu and opens it", async () => {
    const calls = fakeServer("owner", () => ({ body: demoProject }));
    render(<App />);
    await userEvent.click(await screen.findByRole("button", { name: "Create or import project" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Create demo project" }));

    await waitFor(() => expect(calls.filter((call) => call.method === "POST" && call.path.endsWith("/projects/demo"))).toHaveLength(1));
    expect(await screen.findByText("QuaPy Lab demo")).toBeInTheDocument();
  });

  it("explains a failed download instead of leaving the user waiting", async () => {
    fakeServer("owner", () => ({ status: 400, body: { error: { message: "Could not fetch the QuaPy dataset 'hp' for the demo (URLError); check the internet connection and try again." } } }));
    render(<App />);
    await userEvent.click(await screen.findByRole("button", { name: "Create or import project" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Create demo project" }));

    expect(await screen.findByText(/Could not fetch the QuaPy dataset 'hp'/)).toBeInTheDocument();
    expect(screen.queryByText(/Preparing the demo/)).toBeNull();
  });

  it("does not offer project creation to viewers", async () => {
    fakeServer("viewer", () => ({ body: demoProject }));
    render(<App />);
    await waitFor(() => expect(screen.queryByRole("button", { name: "Create or import project" })).toBeNull());
  });
});
