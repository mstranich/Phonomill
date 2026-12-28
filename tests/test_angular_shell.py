import pytest
from fastapi.testclient import TestClient

from phonomill import app as server

client = TestClient(server.app)


@pytest.fixture
def dist(tmp_path, monkeypatch):
    (tmp_path / "index.html").write_text("<app-root></app-root>", encoding="utf8")
    (tmp_path / "main.js").write_text("1", encoding="utf8")
    monkeypatch.setattr(server, "_angular_dist_dir", lambda: tmp_path)


def test_root_serves_angular(dist):
    for path in ["/", "/home", "/editor", "/settings", "/api"]:
        res = client.get(path)
        assert res.status_code == 200 and "app-root" in res.text
    assert client.get("/main.js").text == "1"


def test_missing_build_links_to_legacy(monkeypatch):
    monkeypatch.setattr(server, "_angular_dist_dir", lambda: None)
    res = client.get("/")
    assert res.status_code == 503 and "/legacy/" in res.text
    assert client.get("/main.js").status_code == 404


def test_legacy_serves_original_webui_and_assets():
    res = client.get("/legacy?device=cpu", follow_redirects=False)
    assert res.headers["location"] == "/legacy/?device=cpu"
    res = client.get("/legacy/")
    assert res.status_code == 200 and "js/main.js" in res.text
    for path in ["/legacy/js/main.js", "/legacy/assets/bench.wav", "/assets/recursive.ttf"]:
        assert client.get(path).status_code == 200


def test_server_routes_and_unknown_paths(dist):
    assert client.get("/api/engine").headers["content-type"] == "application/json"
    for path in [
        "/nonexistent",
        "/nonexistent.js",
        "/api/nonexistent",
        "/legacy/nonexistent",
        "/..%5Cserve.py",
    ]:
        assert client.get(path).status_code == 404
