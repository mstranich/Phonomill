import pytest
from fastapi.testclient import TestClient

from phonomill import app as app_mod
from phonomill.runtime import Runtime
from phonomill.settings import DEFAULT_SETTINGS, SettingsError, SettingsStore, validate


def test_defaults_when_missing(tmp_path):
    store = SettingsStore(tmp_path / "settings.toml")
    assert store.get() == DEFAULT_SETTINGS
    assert store.last_error is None


def test_round_trip_toml(tmp_path):
    path = tmp_path / "settings.toml"
    store = SettingsStore(path)
    saved = store.save({"model": "large-q4", "threads": 8, "idleSeconds": 120, "decoderGpu": True})
    assert saved["model"] == "large-q4"
    assert saved["threads"] == 8
    assert saved["idleSeconds"] == 120
    assert saved["decoderGpu"] is True

    reloaded = SettingsStore(path)
    assert reloaded.get() == saved
    assert reloaded.last_error is None


@pytest.mark.parametrize(
    "bad",
    [
        {"model": "nonexistent"},
        {"threads": 0},
        {"threads": 65},
        {"threads": True},
        {"idleSeconds": -1},
        {"idleSeconds": 90000},
        {"gpu": "yes"},
    ],
)
def test_validation_rejects_invalid_values(bad):
    with pytest.raises(SettingsError):
        validate(bad)


def test_corrupt_toml_falls_back_to_defaults(tmp_path):
    path = tmp_path / "settings.toml"
    path.write_text("this is = [not valid toml", encoding="utf-8")
    store = SettingsStore(path)
    assert store.get() == DEFAULT_SETTINGS
    assert store.last_error is not None


def test_unwritable_path_preserves_last_valid(tmp_path, monkeypatch):
    store = SettingsStore(tmp_path / "settings.toml")
    store.save({"threads": 6})

    def fail_replace(_src, _dst):
        raise OSError("read-only filesystem")

    monkeypatch.setattr("phonomill.settings.os.replace", fail_replace)
    with pytest.raises(OSError):
        store.save({"threads": 12})
    assert store.get()["threads"] == 6


def test_runtime_restores_without_spawning_worker(tmp_path):
    path = tmp_path / "settings.toml"
    store = SettingsStore(path)
    store.save({"model": "large-q4", "threads": 6, "idleSeconds": 300})

    rt = Runtime(gpu=None, settings_store=SettingsStore(path))
    st = rt.status()
    assert st["loaded"] is None
    assert st["pid"] is None
    assert st["idleSeconds"] == 300
    assert st["selected"]["model"] == "large-q4"
    assert st["selected"]["threads"] == 6


def test_settings_api_and_requires_reload(tmp_path, monkeypatch):
    rt = Runtime(gpu=None, settings_store=SettingsStore(tmp_path / "settings.toml"))
    monkeypatch.setattr(app_mod, "runtime", rt)
    client = TestClient(app_mod.app)

    r = client.get("/api/settings")
    assert r.status_code == 200
    body = r.json()
    assert body["settings"]["threads"] == 4
    assert body["requiresReload"] is False

    # Simulate a loaded worker profile so changing threads marks requiresReload=True.
    rt.profile = ("q4", False, False, False, 4)
    r = client.put("/api/settings", json={"threads": 8}, headers={"X-Phonomill": "1"})
    assert r.status_code == 200
    body = r.json()
    assert body["settings"]["threads"] == 8
    assert body["requiresReload"] is True

    bad = client.put("/api/settings", json={"threads": 999}, headers={"X-Phonomill": "1"})
    assert bad.status_code == 422
