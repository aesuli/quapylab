"""Project -> CSV import -> workflow construction -> process-backed run -> report."""

import random
from pathlib import Path

from playwright.sync_api import Page, expect

# Nodes in connection order: (source node type, output port, target node type, input port)
EDGES = [
    ("dataset", "all", "split", "dataset"),
    ("split", "train", "fit_quantifier", "train"),
    ("split", "test", "evaluation", "test"),
    ("logistic_regression", "classifier", "acc", "classifier"),
    ("acc", "quantifier", "fit_quantifier", "quantifier"),
    ("fit_quantifier", "quantifier", "evaluation", "quantifier"),
    ("evaluation", "report", "report", "evaluation"),
]
NODE_TITLES = [
    "Dataset",
    "Split",
    "Logistic regression",
    "ACC",
    "Fit quantifier",
    "Evaluation",
    "Report",
]


def write_csv(path: Path) -> Path:
    rng = random.Random(7)
    lines = ["x1,x2,label"]
    for _ in range(300):
        label = rng.random() < 0.4
        centre = 1.5 if label else -1.5
        name = "pos" if label else "neg"
        lines.append(f"{rng.gauss(centre, 1):.4f},{rng.gauss(centre, 1):.4f},{name}")
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return path


def handle(page: Page, node_type: str, side: str, port: str):
    node = page.locator(f'.react-flow__node[data-id^="{node_type}-"]')
    return node.locator(f'.react-flow__handle.{side}[data-handleid="{port}"]')


def connect(page: Page, source: tuple[str, str], target: tuple[str, str]) -> None:
    start = handle(page, source[0], "source", source[1]).bounding_box()
    end = handle(page, target[0], "target", target[1]).bounding_box()
    assert start and end, f"missing handle {source} -> {target}"
    page.mouse.move(start["x"] + start["width"] / 2, start["y"] + start["height"] / 2)
    page.mouse.down()
    page.mouse.move(end["x"] + end["width"] / 2, end["y"] + end["height"] / 2, steps=12)
    page.mouse.up()


def test_csv_to_report(page: Page, tmp_path: Path) -> None:
    # Project
    page.get_by_role("button", name="Create or import project").click()
    page.get_by_role("menuitem", name="New project…").click()
    page.get_by_label("Project name").fill("E2E project")
    page.get_by_role("button", name="Create", exact=True).click()
    page.locator(".project-row", has_text="E2E project").click()

    # Dataset import
    csv = write_csv(tmp_path / "blobs.csv")
    page.get_by_role("button", name="Library").click()
    page.locator(".menu-item", has_text="Import CSV/TSV").locator("input").set_input_files(str(csv))
    wizard = page.get_by_role("dialog")
    expect(wizard).to_contain_text("300 rows")
    # Roles are suggested from the data: numeric columns are features, "label" is the label.
    expect(wizard.get_by_label("Role of label")).to_have_value("label")
    expect(wizard.get_by_label("Role of x1")).to_have_value("feature")
    wizard.get_by_role("button", name="Import dataset").click()
    expect(page.locator(".dataset-preview")).to_contain_text("300 rows imported")

    # Workflow construction: add nodes
    for title in NODE_TITLES:
        page.get_by_role("button", name="+ Add node").click()
        entry = page.locator(
            ".node-palette-list > button", has=page.locator("strong", has_text=title)
        )
        entry.first.click()
    page.get_by_role("button", name="Auto layout").click()
    page.locator(".react-flow__controls-fitview").click()
    expect(page.locator(".react-flow__node")).to_have_count(len(NODE_TITLES))

    # Configure the dataset node
    page.locator('.react-flow__node[data-id^="dataset-"]').click()
    inspector = page.locator(".node-inspector")
    inspector.locator("select").first.select_option(index=1)
    # Representation, label and features come from the roles recorded at import.
    label_select = inspector.locator("label", has_text="label_column").locator("select")
    expect(label_select).to_have_value("label")

    # Connectors
    for count, (source_type, source_port, target_type, target_port) in enumerate(EDGES, start=1):
        connect(page, (source_type, source_port), (target_type, target_port))
        label = f"{source_type}.{source_port} -> {target_type}.{target_port}"
        expect(page.locator(".react-flow__edge"), label).to_have_count(count)

    # Run (the first save asks for a workflow name in a dialog)
    expect(page.get_by_text("Unsaved changes")).to_be_visible()
    page.get_by_role("button", name="▶ Save & run").click()
    naming = page.get_by_role("dialog", name="Name this workflow")
    naming.get_by_label("Name").fill("E2E workflow")
    naming.get_by_role("button", name="Save").click()
    expect(page.get_by_text("Unsaved changes")).to_have_count(0)
    expect(page.get_by_role("status").filter(has_text="Saved")).to_be_visible()
    panel = page.locator(".run-panel")
    expect(panel).to_be_visible()
    expect(panel.locator(".node-state--succeeded").first).to_be_visible(timeout=120_000)
    expect(panel.locator(".node-state--failed")).to_have_count(0)
    status = panel.locator(".run-panel__heading .node-state").first
    expect(status).to_have_text("succeeded", timeout=120_000)

    # Report retrieval
    with page.expect_download() as download:
        panel.get_by_role("button", name="Export CSV").first.click()
    assert Path(download.value.path()).stat().st_size > 0

    # Dirty state and keyboard: deleting a node marks the workflow unsaved; undo restores it.
    page.locator(".react-flow__node").first.click()
    page.keyboard.press("Delete")
    expect(page.get_by_role("status").filter(has_text="Unsaved changes")).to_be_visible()
    page.keyboard.press("Control+z")
    expect(page.get_by_role("status").filter(has_text="Saved")).to_be_visible()
