import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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
    const block = { dataset_id: "evaluations", protocol: "app", paired_sample_ids: ["s1", "s2"], metric_names: ["mae"], classes: ["n", "p"], methods, rankings: { mae: [{ rank: 1, method_id: "acc", value: 0.1 }, { rank: 2, method_id: "pacc", value: 0.1 }] } };
    render(<ComparisonPanel close={() => {}} comparison={{ schema_version: 2, datasets: [block], summary: { method_ids: ["acc", "pacc"], metric_names: ["mae"], values: {}, average_ranks: {} } }} />);
    expect(screen.getByRole("img", { name: "Mean absolute error" })).toBeTruthy();
    expect(screen.getByRole("img", { name: "True vs estimated prevalence of p" })).toBeTruthy();
  });

  it("offers a dataset picker and an all-datasets summary only for several datasets", async () => {
    const block = (dataset_id: string, acc: number, pacc: number) => ({
      dataset_id,
      protocol: "app",
      paired_sample_ids: ["s1"],
      metric_names: ["mae"],
      methods: [
        { method_id: "acc", quantifier: "acc", metrics: { mae: acc } },
        { method_id: "pacc", quantifier: "pacc", metrics: { mae: pacc } },
      ],
      rankings: { mae: acc < pacc ? [{ rank: 1, method_id: "acc", value: acc }, { rank: 2, method_id: "pacc", value: pacc }] : [{ rank: 1, method_id: "pacc", value: pacc }, { rank: 2, method_id: "acc", value: acc }] },
    });
    const comparison = {
      schema_version: 2,
      datasets: [block("first", 0.1, 0.2), block("second", 0.3, 0.1)],
      summary: {
        method_ids: ["acc", "pacc"],
        metric_names: ["mae"],
        values: { mae: { first: { acc: 0.1, pacc: 0.2 }, second: { acc: 0.3, pacc: 0.1 } } },
        average_ranks: { mae: [{ rank: 1, method_id: "acc", average_rank: 1.5, datasets: 2 }, { rank: 2, method_id: "pacc", average_rank: 1.5, datasets: 2 }] },
      },
    };
    render(<ComparisonPanel close={() => {}} comparison={comparison} />);
    expect(screen.getByRole("table", { name: "MAE by dataset and method" })).toBeTruthy();
    expect(screen.getAllByText("1.50").length).toBe(2);
    await userEvent.selectOptions(screen.getByLabelText("Dataset shown"), "second");
    expect(screen.queryByRole("table", { name: "MAE by dataset and method" })).toBeNull();
    expect(screen.getByText("0.300000")).toBeTruthy();
  });

  it("says which methods were left out of a dataset and why", () => {
    const block = {
      dataset_id: "s2",
      protocol: "app",
      paired_sample_ids: ["s1"],
      metric_names: ["mae"],
      methods: [{ method_id: "acc", quantifier: "acc", metrics: { mae: 0.1 } }],
      rankings: { mae: [{ rank: 1, method_id: "acc", value: 0.1 }] },
      failures: [{ method_id: "hdy", reason: "HDy works only on binary problems" }],
    };
    render(<ComparisonPanel close={() => {}} comparison={{ schema_version: 2, datasets: [block], summary: { method_ids: ["acc"], metric_names: ["mae"], values: {}, average_ranks: {} } }} />);
    expect(screen.getByLabelText("Methods not evaluated").textContent).toContain("HDy works only on binary problems");
  });

  it("computes box statistics", () => {
    expect(boxStats([1, 2, 3, 4, 5])).toEqual({ min: 1, q1: 2, median: 3, q3: 4, max: 5 });
  });
});
