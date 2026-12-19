from fastapi.testclient import TestClient

from earforge.app import _angular_dist_dir, app


def test_root_serves_legacy_webui():
    client = TestClient(app)
    res = client.get("/")
    assert res.status_code == 200
    assert "text/html" in res.headers.get("content-type", "")
    assert "app-root" not in res.text


def test_angular_app_and_spa_route():
    client = TestClient(app)
    res = client.get("/app/")
    if _angular_dist_dir() is None:
        assert res.status_code == 404
        return
    assert res.status_code == 200
    assert "app-root" in res.text
    res_home = client.get("/app/home")
    assert res_home.status_code == 200
    assert "app-root" in res_home.text


def test_unknown_paths_return_404():
    client = TestClient(app)
    assert client.get("/nonexistent-path").status_code == 404
    assert client.get("/app/nonexistent.js").status_code == 404
