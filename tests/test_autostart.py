from fastapi.testclient import TestClient

from phonomill import app as app_mod
from phonomill import autostart


def test_command_line_uses_tray_flag():
    cmd = autostart.command_line()
    assert "--tray" in cmd
    assert "serve.py" in cmd


def test_autostart_api_get_and_put(monkeypatch):
    state = {"enabled": False}
    monkeypatch.setattr(autostart, "is_enabled", lambda: state["enabled"])

    def fake_set(val: bool) -> bool:
        state["enabled"] = val
        return val

    monkeypatch.setattr(autostart, "set_enabled", fake_set)
    monkeypatch.setattr(autostart, "is_supported", lambda: True)

    client = TestClient(app_mod.app)
    r = client.get("/api/autostart")
    assert r.status_code == 200
    assert r.json() == {"enabled": False, "supported": True}

    r = client.put("/api/autostart", json={"enabled": True}, headers={"X-Phonomill": "1"})
    assert r.status_code == 200
    assert r.json() == {"enabled": True, "supported": True}
    assert state["enabled"] is True

    r = client.put("/api/autostart", json={"enabled": "yes"}, headers={"X-Phonomill": "1"})
    assert r.status_code == 422
