import sys
from types import ModuleType, SimpleNamespace

from quapylab import __version__
from quapylab.app import create_app
from quapylab.config import DeploymentMode
from quapylab.desktop import NativeDesktopBridge, run_desktop
from quapylab.domain.actor import desktop_actor
from quapylab.persistence.models import Group, GroupMembership, MembershipRole, User


def test_liveness() -> None:
    client = create_app({"TESTING": True}).test_client()

    response = client.get("/api/v1/health/live")

    assert response.status_code == 200
    assert response.get_json() == {"status": "ok"}


def test_version_describes_internal_api() -> None:
    client = create_app({"TESTING": True}).test_client()

    response = client.get("/api/v1/version")

    assert response.status_code == 200
    assert response.get_json() == {
        "api_stability": "internal",
        "application": "quapylab",
        "version": __version__,
    }


def test_native_bridge_saves_an_artifact_through_the_desktop_dialog(tmp_path, monkeypatch) -> None:
    destination = tmp_path / "evaluation.json"
    webview = ModuleType("webview")
    webview.SAVE_DIALOG = 30  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "webview", webview)

    class Client:
        @staticmethod
        def get(path: str):
            assert path == "/api/v1/artifacts/artifact-1/download"
            return SimpleNamespace(
                status_code=200,
                data=b'{"value": 0.1}',
                headers={"Content-Disposition": 'attachment; filename="evaluation.json"'},
            )

    application = SimpleNamespace(test_client=lambda: Client())
    window = SimpleNamespace(create_file_dialog=lambda dialog, save_filename: (str(destination),))
    bridge = NativeDesktopBridge(application)
    bridge.bind_window(window)

    result = bridge.download_artifact("artifact-1")

    assert result == {"saved": True, "path": str(destination)}
    assert destination.read_bytes() == b'{"value": 0.1}'


def test_frontend_entrypoint_is_available_with_or_without_a_build() -> None:
    client = create_app({"TESTING": True}).test_client()

    response = client.get("/")

    assert response.status_code == 200


def test_unknown_api_route_is_not_rewritten_to_the_frontend() -> None:
    client = create_app({"TESTING": True}).test_client()

    response = client.get("/api/v1/does-not-exist")

    assert response.status_code == 404


def test_desktop_smoke_path_does_not_open_a_window() -> None:
    assert run_desktop(smoke_test=True) == 0


def test_desktop_mode_exposes_a_stable_implicit_actor() -> None:
    application = create_app({"TESTING": True, "QUAPYLAB_MODE": "desktop"})

    with application.test_request_context("/"):
        application.preprocess_request()
        from flask import g

        assert g.actor.deployment_mode == "desktop"


def test_runtime_environment_selects_web_mode(monkeypatch) -> None:
    monkeypatch.setenv("QUAPYLAB_MODE", "web")
    monkeypatch.setenv("QUAPYLAB_DATABASE_URL", "sqlite+pysqlite:///:memory:")

    application = create_app({"TESTING": True})

    assert application.extensions["quapylab.config"].mode is DeploymentMode.WEB
    assert (
        application.extensions["quapylab.config"].database_url == "sqlite+pysqlite:///:memory:"
    )


def test_node_types_are_published_by_the_server() -> None:
    client = create_app({"TESTING": True}).test_client()

    response = client.get("/api/v1/node-types")

    assert response.status_code == 200
    body = response.get_json()
    assert body["schema_version"] == 1
    assert [item["type"] for item in body["items"]] == [
        "acc",
        "app",
        "apply_preprocessor",
        "categorical_encoder",
        "dataset",
        "dmy",
        "emq",
        "evaluation",
        "evaluation_comparison",
        "fit_quantifier",
        "hdy",
        "load_model",
        "logistic_regression",
        "method_comparison",
        "model_selection",
        "npp",
        "pacc",
        "pcc",
        "predict_prevalence",
        "preprocessing",
        "protocol_evaluation",
        "random_forest",
        "report",
        "save_model",
        "split",
        "text_vectorizer",
    ]

    definitions = {item["type"]: item for item in body["items"]}
    assert definitions["app"]["config_schema"]["properties"]["repeats"]["default"] == 10
    assert definitions["npp"]["config_schema"]["properties"]["repeats"]["default"] == 100
    assert definitions["acc"]["config_schema"]["properties"]["solver"]["default"] == ("minimize")
    emq = definitions["emq"]["config_schema"]["properties"]
    assert emq["calib"]["enum"] == ["none", "nbvs", "bcts", "ts", "vs"]
    assert emq["on_calib_error"]["x-show-when"] == {"calib": ["nbvs", "bcts", "ts", "vs"]}
    dmy = definitions["dmy"]["config_schema"]["properties"]
    assert dmy["nbins"]["default"] == 8
    assert dmy["search"]["default"] == "optim_minimize"
    assert definitions["logistic_regression"]["outputs"][0]["data_type"] == "classifier_spec"
    assert [port["name"] for port in definitions["dataset"]["outputs"]] == [
        "all",
        "train",
        "test",
    ]
    assert "c" in definitions["logistic_regression"]["config_schema"]["properties"]
    assert "n_estimators" in definitions["random_forest"]["config_schema"]["properties"]
    assert definitions["acc"]["inputs"][0]["data_type"] == "classifier_spec"
    assert definitions["acc"]["outputs"][0]["data_type"] == "quantifier_spec"
    assert definitions["fit_quantifier"]["inputs"][1]["data_type"] == "quantifier_spec"
    assert definitions["fit_quantifier"]["outputs"][0]["data_type"] == "fitted_quantifier"
    assert definitions["model_selection"]["inputs"][1]["data_type"] == "quantifier_spec"


def test_web_mode_is_explicit() -> None:
    application = create_app({"TESTING": True, "QUAPYLAB_MODE": "web"})

    assert application.extensions["quapylab.config"].mode is DeploymentMode.WEB


def test_web_mode_serves_the_frontend_but_protects_the_api() -> None:
    client = create_app({"TESTING": True, "QUAPYLAB_MODE": "web"}).test_client()

    assert client.get("/").status_code == 200
    assert client.get("/api/v1/auth/session").status_code == 401
    assert client.get("/api/v1/node-types").status_code == 401
    assert client.get("/api/v1/does-not-exist").status_code == 404


def test_desktop_session_is_implicit_without_identity_controls() -> None:
    client = create_app({"TESTING": True, "QUAPYLAB_MODE": "desktop"}).test_client()

    response = client.get("/api/v1/auth/session")

    assert response.status_code == 200
    assert response.get_json()["deployment_mode"] == "desktop"
    assert response.get_json()["csrf_token"] is None


def test_desktop_mode_bootstraps_its_implicit_personal_workspace() -> None:
    application = create_app({"TESTING": True, "QUAPYLAB_MODE": "desktop"})
    database = application.extensions["quapylab.database"]
    actor = desktop_actor()

    with database.transaction() as session:
        assert session.get(User, str(actor.user_id)) is not None
        assert session.get(Group, str(actor.group_id)) is not None
        membership = session.query(GroupMembership).one()
        assert membership.role == MembershipRole.OWNER
