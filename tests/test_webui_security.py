"""Tests for the 3-tier WebUI security model (desktop, localhost, remote)."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from phonomill import app as app_mod


def _client(host: str, *, server_port: int = 8232) -> TestClient:
    return TestClient(app_mod.app, client=(host, 50000), base_url=f"http://localhost:{server_port}")


@pytest.fixture()
def lan_scope(monkeypatch):
    orig_port = app_mod._internal_port
    orig_token = app_mod._desktop_token
    app_mod._internal_port = 18232
    token = app_mod.init_desktop_token()
    cfg = dict(app_mod.runtime.settings.get())
    cfg["lanEnabled"] = True
    cfg["internetEnabled"] = False
    monkeypatch.setattr(app_mod.runtime.settings, "get", lambda: cfg)
    try:
        yield token
    finally:
        app_mod._internal_port = orig_port
        app_mod._desktop_token = orig_token


def test_capabilities_by_scope(lan_scope):
    desktop = _client("127.0.0.1", server_port=18232)
    desktop.cookies.set(app_mod._DESKTOP_COOKIE, lan_scope)
    r = desktop.get("/api/capabilities")
    assert r.status_code == 200
    assert r.json()["scope"] == "desktop"
    assert r.json()["canManageOnline"] is True
    assert r.json()["canManageBatch"] is True
    assert r.json()["canManageWatch"] is True
    assert r.json()["canManageService"] is True
    assert r.json()["canToggleApi"] is True

    # Missing desktop cookie on internal port falls back to localhost, not desktop.
    no_cookie = _client("127.0.0.1", server_port=18232)
    r = no_cookie.get("/api/capabilities")
    assert r.status_code == 200
    assert r.json()["scope"] == "localhost"
    assert r.json()["canManageOnline"] is False

    local = _client("127.0.0.1", server_port=8232)
    r = local.get("/api/capabilities")
    assert r.status_code == 200
    assert r.json()["scope"] == "localhost"
    assert r.json()["canManageService"] is True
    assert r.json()["canToggleApi"] is False
    assert r.json()["canManageModels"] is True
    assert r.json()["canManageBatch"] is False
    assert r.json()["canAccessServerMedia"] is True

    remote = _client("192.168.1.50", server_port=8232)
    r = remote.get("/api/capabilities")
    assert r.status_code == 200
    assert r.json()["scope"] == "remote"
    assert r.json()["canManageService"] is False
    assert r.json()["canManageAutostart"] is False
    assert r.json()["canManageModels"] is False
    assert r.json()["canManageDevice"] is False
    assert r.json()["canControlEngine"] is False
    assert r.json()["canManageOnline"] is False
    assert r.json()["canManageBatch"] is False
    assert r.json()["canManageWatch"] is False
    assert r.json()["canAccessServerMedia"] is False


def test_remote_blocked_from_admin_and_desktop_endpoints(lan_scope):
    remote = _client("192.168.1.50", server_port=8232)
    hdrs = {"X-Phonomill": "1"}

    for method, path, kwargs in [
        ("PUT", "/api/service", {"json": {"apiEnabled": False}}),
        ("GET", "/api/autostart", {}),
        ("PUT", "/api/autostart", {"json": {"enabled": True}}),
        ("POST", "/api/models/q4", {}),
        ("DELETE", "/api/models/q4", {}),
        ("PUT", "/api/settings", {"json": {"threads": 2}}),
        ("POST", "/api/load", {"json": {"model": "q4"}}),
        ("POST", "/api/unload", {}),
        ("POST", "/api/online/search", {"json": {"query": "test"}}),
        ("POST", "/api/online/preview", {"json": {"url": "https://example.com"}}),
        ("POST", "/api/online/downloads", {"json": {"url": "https://example.com"}}),
        ("POST", "/api/online/downloads/clear", {}),
        ("POST", "/api/online/proxy", {"json": {"url": "https://example.com"}}),
        ("POST", "/api/batch/clear", {}),
        ("PUT", "/api/batch/order", {"json": {"order": []}}),
        ("POST", "/api/batch/open", {"json": {"id": "x"}}),
        ("POST", "/api/watch", {"json": {"path": "/tmp"}}),
        ("DELETE", "/api/watch/missing", {}),
        ("GET", "/api/recent", {}),
    ]:
        r = remote.request(method, path, headers=hdrs, **kwargs)
        assert r.status_code == 403, f"Expected 403 for {method} {path}, got {r.status_code}"


def test_remote_can_read_status_endpoints(lan_scope):
    remote = _client("192.168.1.50", server_port=8232)
    for path in (
        "/api/capabilities",
        "/api/service",
        "/api/engine",
        "/api/models",
        "/api/usage",
        "/api/settings",
        "/api/online/status",
        "/api/online/downloads",
        "/api/batch",
        "/api/watch",
    ):
        r = remote.get(path)
        assert r.status_code == 200, f"Expected 200 for GET {path}, got {r.status_code}"


def test_localhost_blocked_from_desktop_only_endpoints(lan_scope):
    local = _client("127.0.0.1", server_port=8232)
    hdrs = {"X-Phonomill": "1"}

    for method, path, kwargs in [
        ("POST", "/api/online/downloads", {"json": {"url": "https://example.com"}}),
        ("POST", "/api/online/proxy", {"json": {"url": "https://example.com"}}),
        ("POST", "/api/batch/clear", {}),
        ("POST", "/api/batch/open", {"json": {"id": "x"}}),
        ("POST", "/api/watch", {"json": {"path": "/tmp"}}),
        ("PUT", "/api/settings", {"json": {"youtubeEnabled": True}}),
        ("PUT", "/api/service", {"json": {"apiEnabled": False}}),
    ]:
        r = local.request(method, path, headers=hdrs, **kwargs)
        assert r.status_code == 403, f"Expected 403 for {method} {path}, got {r.status_code}"

    assert local.get("/api/recent").status_code == 200
