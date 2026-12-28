"""Tests for the atomic on-disk recent index and /api/recent endpoints."""

from __future__ import annotations

import json
from pathlib import Path

from fastapi.testclient import TestClient

from phonomill import app as server_app
from phonomill import projects, recent
from phonomill.media import refs


def _make_media(tmp_path: Path, name: str = "sample.wav") -> Path:
    path = tmp_path / name
    path.write_bytes(b"RIFF" + b"\x00" * 64)
    return path


def _make_project(media: Path) -> Path:
    proj_path = projects.project_path(media)
    doc = projects.build(
        {
            "version": 1,
            "media": {"name": media.name},
            "duration": 12.5,
            "model": "q4",
            "models": [],
            "language": "en",
            "words": [{"text": "hello", "start": 0.0, "end": 0.5, "speaker": 0}],
            "speakers": ["Speaker 1"],
            "completed": [{"start": 0.0, "end": 12.5}],
            "complete": True,
            "savedAt": 1,
            "revision": 0,
        },
        media,
        1,
    )
    projects.save(proj_path, doc)
    return proj_path


def test_record_deduplicates_and_persists_atomically(tmp_path: Path):
    index_path = tmp_path / "recent.json"
    store = recent.RecentStore(index_path)
    media = _make_media(tmp_path, "talk.wav")

    first = store.record(media, duration_sec=42.0, complete=False, speaker_count=2)
    assert first["name"] == "talk.wav"
    assert first["durationSec"] == 42.0
    assert first["complete"] is False
    assert first["speakerCount"] == 2
    assert first["mediaExists"] is True

    # Re-recording with omitted optional fields preserves existing metadata.
    second = store.record(media)
    assert second["id"] == first["id"]
    assert second["durationSec"] == 42.0
    assert second["speakerCount"] == 2

    items = store.list_items()
    assert len(items) == 1
    raw = json.loads(index_path.read_text(encoding="utf-8"))
    assert raw["version"] == 1
    assert len(raw["items"]) == 1


def test_missing_media_and_project_are_not_removed_silently(tmp_path: Path):
    store = recent.RecentStore(tmp_path / "recent.json")
    media = _make_media(tmp_path, "moved.wav")
    proj = _make_project(media)
    store.record(media, project_path=proj, duration_sec=12.5, complete=True)

    # Delete media, keep project.
    media.unlink()
    items = store.list_items()
    assert len(items) == 1
    assert items[0]["mediaExists"] is False
    assert items[0]["projectExists"] is True


def test_relocate_and_remove_keep_files_on_disk(tmp_path: Path):
    store = recent.RecentStore(tmp_path / "recent.json")
    old_media = _make_media(tmp_path, "old.wav")
    new_media = _make_media(tmp_path, "new.wav")
    entry = store.record(old_media)
    old_media.unlink()

    updated = store.relocate(entry["id"], new_media)
    assert updated is not None
    assert updated["name"] == "new.wav"
    assert updated["mediaExists"] is True

    assert store.remove(entry["id"]) is True
    assert store.list_items() == []
    # Removing from recents must never delete the media file on disk.
    assert new_media.is_file()


def test_recent_api_endpoints(tmp_path: Path, monkeypatch):
    store = recent.RecentStore(tmp_path / "recent.json")
    monkeypatch.setattr(recent, "recent_store", store)

    media = _make_media(tmp_path, "clip.wav")
    proj = _make_project(media)
    entry = store.record(media, project_path=proj, duration_sec=12.5, complete=True)

    client = TestClient(server_app.app, base_url="http://127.0.0.1:8232")
    headers = {"X-Phonomill": "1"}

    res = client.get("/api/recent")
    assert res.status_code == 200
    assert len(res.json()["items"]) == 1

    open_res = client.post(f"/api/recent/{entry['id']}/open", headers=headers)
    assert open_res.status_code == 200
    assert open_res.json()["name"] == "clip.wav"

    proj_res = client.get(f"/api/recent/{entry['id']}/project")
    assert proj_res.status_code == 200
    assert proj_res.json()["media"]["name"] == "clip.wav"

    # Relocate to a new file.
    relocated_media = _make_media(tmp_path, "clip-renamed.wav")
    new_ref = refs.register(relocated_media)
    rel_res = client.post(
        f"/api/recent/{entry['id']}/relocate", json={"ref": new_ref["ref"]}, headers=headers
    )
    assert rel_res.status_code == 200
    assert rel_res.json()["name"] == "clip-renamed.wav"
    assert rel_res.json()["mediaExists"] is True

    # Delete from recents.
    del_res = client.delete(f"/api/recent/{entry['id']}", headers=headers)
    assert del_res.status_code == 200
    assert client.get("/api/recent").json()["items"] == []
    assert relocated_media.is_file()
