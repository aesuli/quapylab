import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { describeArtifact } from "../artifacts";
import { boxStats } from "../charts";
import { ComparisonPanel } from "../RunPanels";
import { ResultPanel } from "../ResultViewer";

const sample = (truth: number, estimate: number) => ({ true_prevalence: [1 - truth, truth], estimated_prevalence: [1 - estimate, estimate], metrics: { ae: Math.abs(truth - estimate) } });

describe("result viewer", () => {
  it("offers View on results and keeps plumbing artifacts download-only", () => {
    const base = { id: "a", size_bytes: 10 };
    const labels = (kind: string, media_type: string) => describeArtifact({ ...base, kind, media_type } as never).actions.map((action) => action.label);
    expect(labels("evaluation-result", "application/json")).toContain("View");
    expect(labels("evaluation-report", "text/html")).toContain("View");
    expect(labels("quapy-quantifier", "application/x+pickle")).not.toContain("View");
  });

  it("plots a protocol evaluation as scatter and error spread", () => {
    render(<ResultPanel close={() => {}} content={{ kind: "evaluation", title: "Evaluation result", data: { quantifier: "pacc", classes: ["neg", "pos"], metrics: { mae: 0.1 }, samples: [sample(0.2, 0.25), sample(0.8, 0.7)] } }} />);
    expect(screen.getByRole("img", { name: "True vs estimated prevalence of pos" })).toBeTruthy();
    expect(screen.getByRole("img", { name: "Absolute error per sample" })).toBeTruthy();
    expect(screen.getAllByText("0.1").length).toBeGreaterThan(0);
  });

  it("plots a single evaluation as true against estimated bars", () => {
    render(<ResultPanel close={() => {}} content={{ kind: "evaluation", title: "Evaluation result", data: { classes: ["a", "b"], true_prevalence: [0.4, 0.6], estimated_prevalence: [0.5, 0.5] } }} />);
    expect(screen.getByRole("img", { name: "Class prevalence" })).toBeTruthy();
  });

  it("plots model selection with the winner marked", () => {
    const { container } = render(<ResultPanel close={() => {}} content={{ kind: "selection", title: "Model selection result", data: { method: "pacc", error: "mae", best_params: { classifier__C: 1 }, best_score: 0.05, fit_time_seconds: 2, parameter_grid: { classifier__C: [0.01, 1, 100] }, attempts: { a: 0.2, b: 0.05, c: 0.1 }, errors: [] } }} />);
    expect(screen.getByRole("img", { name: "MAE for each candidate" })).toBeTruthy();
    expect(screen.getByText(/best classifier__C = 1/)).toBeTruthy();
    const titles = [...container.querySelectorAll("circle title")].map((node) => node.textContent);
    expect(titles).toEqual(["classifier__C = 0.01: 0.2", "classifier__C = 1: 0.05 (selected)", "classifier__C = 100: 0.1"]);
  });

  it("shows reports in a sandboxed frame", () => {
    render(<ResultPanel close={() => {}} content={{ kind: "html", title: "Report", html: "<p>hi</p>" }} />);
    expect(screen.getByTitle("Report").getAttribute("sandbox")).toBe("");
  });

  it("adds plots to a comparison that carries its samples", () => {
    const methods = ["acc", "pacc"].map((id) => ({ method_id: id, quantifier: id, metrics: { mae: 0.1 }, samples: [sample(0.2, 0.3), sample(0.7, 0.6)] }));
    render(<ComparisonPanel close={() => {}} comparison={{ protocol: "app", paired_sample_ids: ["s1", "s2"], metric_names: ["mae"], classes: ["n", "p"], methods, rankings: { mae: [{ rank: 1, method_id: "acc", value: 0.1 }, { rank: 2, method_id: "pacc", value: 0.1 }] } }} />);
    expect(screen.getByRole("img", { name: "Mean absolute error" })).toBeTruthy();
    expect(screen.getByRole("img", { name: "True vs estimated prevalence of p" })).toBeTruthy();
  });

  it("computes box statistics", () => {
    expect(boxStats([1, 2, 3, 4, 5])).toEqual({ min: 1, q1: 2, median: 3, q3: 4, max: 5 });
  });
});
