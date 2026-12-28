import socket

import httpx
from fastapi.testclient import TestClient

from phonomill import app as app_mod
from phonomill import service
from phonomill.runtime import Runtime
from phonomill.settings import SettingsStore


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def test_public_listener_hot_start_rebind_and_stop(tmp_path, monkeypatch):
    rt = Runtime(gpu=None, settings_store=SettingsStore(tmp_path / "settings.toml"))
    listener = service.PublicListener()
    monkeypatch.setattr(app_mod, "runtime", rt)
    monkeypatch.setattr(app_mod, "public_listener", listener)
    client = TestClient(app_mod.app)

    try:
        r = client.get("/api/service")
        assert r.status_code == 200
        body = r.json()
        assert body["port"] == 8232
        assert body["apiEnabled"] is False
        assert body["running"] is False

        p1 = _free_port()
        r = client.put(
            "/api/service",
            json={"apiEnabled": True, "port": p1},
            headers={"X-Phonomill": "1"},
        )
        assert r.status_code == 200
        body = r.json()
        assert body["running"] is True
        assert body["activePort"] == p1
        assert httpx.get(f"http://127.0.0.1:{p1}/api/engine", timeout=3).status_code == 200

        # Rebind to a new port in place.
        p2 = _free_port()
        r = client.put("/api/service", json={"port": p2}, headers={"X-Phonomill": "1"})
        assert r.status_code == 200
        assert r.json()["activePort"] == p2
        assert httpx.get(f"http://127.0.0.1:{p2}/api/engine", timeout=3).status_code == 200

        # Disable stops the listener cleanly.
        r = client.put("/api/service", json={"apiEnabled": False}, headers={"X-Phonomill": "1"})
        assert r.status_code == 200
        assert r.json()["running"] is False
    finally:
        listener.stop()


def test_port_conflict_returns_409_and_reverts(tmp_path, monkeypatch):
    rt = Runtime(gpu=None, settings_store=SettingsStore(tmp_path / "settings.toml"))
    listener = service.PublicListener()
    monkeypatch.setattr(app_mod, "runtime", rt)
    monkeypatch.setattr(app_mod, "public_listener", listener)
    client = TestClient(app_mod.app)

    blocker = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    blocker.bind(("127.0.0.1", 0))
    blocker.listen(1)
    busy_port = blocker.getsockname()[1]
    try:
        r = client.put(
            "/api/service",
            json={"apiEnabled": True, "port": busy_port},
            headers={"X-Phonomill": "1"},
        )
        assert r.status_code == 409
        assert rt.settings.get()["apiEnabled"] is False
        assert listener.running is False
    finally:
        blocker.close()
        listener.stop()


def test_client_ip_scope_filtering():
    assert service.is_client_allowed("127.0.0.1", lan_enabled=False, internet_enabled=False)
    assert not service.is_client_allowed("192.168.1.25", lan_enabled=False, internet_enabled=False)
    assert service.is_client_allowed("192.168.1.25", lan_enabled=True, internet_enabled=False)
    assert not service.is_client_allowed("8.8.8.8", lan_enabled=True, internet_enabled=False)
    assert service.is_client_allowed("8.8.8.8", lan_enabled=True, internet_enabled=True)
    # Internet flag without LAN is not allowed.
    assert not service.is_client_allowed("8.8.8.8", lan_enabled=False, internet_enabled=True)


def test_external_http_blocked_when_api_disabled(tmp_path, monkeypatch):
    rt = Runtime(gpu=None, settings_store=SettingsStore(tmp_path / "settings.toml"))
    monkeypatch.setattr(app_mod, "runtime", rt)
    client = TestClient(app_mod.app)
    r = client.post("/v1/audio/transcriptions")
    assert r.status_code == 403


def test_internal_port_blocks_webui_but_allows_desktop_and_api(monkeypatch):
    client = TestClient(app_mod.app)
    monkeypatch.setattr(app_mod, "_internal_port", 80)
    assert client.get("/").status_code == 404
    assert client.get("/settings").status_code == 404
    assert client.get("/api/engine").status_code == 200
    assert client.get("/desktop/").status_code in (200, 503)
