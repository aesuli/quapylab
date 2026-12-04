"""Fixtures for browser-level tests. Run with: pytest -m e2e (needs the built frontend)."""

import os
import socket
import subprocess
import sys
import time
import urllib.request
from collections.abc import Iterator
from pathlib import Path

import pytest

pytest.importorskip("playwright")

ROOT = Path(__file__).resolve().parents[2]


def pytest_collection_modifyitems(items: list[pytest.Item]) -> None:
    for item in items:
        if "e2e" in str(item.fspath).replace("\\", "/"):
            item.add_marker(pytest.mark.e2e)


def _free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


@pytest.fixture(scope="session")
def server(tmp_path_factory: pytest.TempPathFactory) -> Iterator[str]:
    """A real `quapylab serve` process with an isolated database and artifact store."""
    if not (ROOT / "src" / "quapylab" / "static" / "index.html").exists():
        pytest.skip("Frontend is not built: run `npm run build --prefix frontend`.")
    workdir = tmp_path_factory.mktemp("e2e-server")
    port = _free_port()
    env = {
        **os.environ,
        "QUAPYLAB_MODE": "desktop",
        "QUAPYLAB_DATABASE_URL": f"sqlite+pysqlite:///{(workdir / 'lab.sqlite3').as_posix()}",
    }
    process = subprocess.Popen(
        [sys.executable, "-m", "quapylab", "serve", "--port", str(port)],
        cwd=workdir,
        env=env,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    url = f"http://127.0.0.1:{port}"
    try:
        deadline = time.monotonic() + 30
        while time.monotonic() < deadline:
            try:
                urllib.request.urlopen(url, timeout=1).read()
                break
            except OSError as error:
                if process.poll() is not None:
                    raise RuntimeError("quapylab serve exited during startup") from error
                time.sleep(0.3)
        else:
            raise RuntimeError("quapylab serve did not start in time")
        yield url
    finally:
        process.terminate()
        try:
            process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            process.kill()


@pytest.fixture(scope="session")
def browser():
    from playwright.sync_api import Error, sync_playwright

    with sync_playwright() as playwright:
        try:
            instance = playwright.chromium.launch()
        except Error:
            instance = playwright.chromium.launch(channel="chrome")
        yield instance
        instance.close()


@pytest.fixture
def page(browser, server):
    context = browser.new_context(viewport={"width": 1600, "height": 1000})
    page = context.new_page()
    page.goto(server)
    yield page
    context.close()
