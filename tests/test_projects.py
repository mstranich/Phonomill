"""Project schema, storage rules and the /api/media/{ref}/project routes."""

import hashlib
import json
import wave

import pytest
from fastapi.testclient import TestClient

from earforge import media, projects
from earforge.app import app

client = TestClient(app)
headers = {"X-Earforge": "1"}


@pytest.fixture
def clip(tmp_path):
    path = tmp_path / "clip.wav"
    with wave.open(str(path), "wb") as f:
        f.setnchannels(1)
        f.setsampwidth(2)
        f.setframerate(16000)
        f.writeframes(b"\x01\x02" * 4000)
    return path


def body(revision=0):
    return {
        "version": 1,
        "media": {"name": "clip.wav"},
        "duration": 0.5,
        "model": "q4",
        "language": "auto",
        "words": [{"text": "hi", "start": 0.0, "end": 0.5, "speaker": 0}],
        "speakers": ["Speaker 1"],
        "completed": [{"start": 0, "end": 0.5}],
        "complete": True,
        "savedAt": 0,
        "revision": revision,
    }


def test_fingerprint_vector(tmp_path):
    # Shared vector with the Angular client for a 3 MB + 123 byte (i % 251)
    # pattern: size double + first MB + last MB, SHA-256, first 12 bytes hex.
    import struct

    size = (3 << 20) + 123
    data = bytes(i % 251 for i in range(size))
    blob = struct.pack("<d", size) + data[: projects.MB] + data[size - projects.MB :]
    path = tmp_path / "clip.bin"
    path.write_bytes(data)
    assert projects.fingerprint(path) == hashlib.sha256(blob).digest()[:12].hex()
    assert projects.fingerprint(path) == "2379b91bec9feef329d51b04"


def test_validate_rejects(clip):
    bad = body()
    bad["version"] = 2
    with pytest.raises(projects.VersionError):
        projects.validate(bad)
    bad = body()
    bad["words"] = [{"text": "x", "start": 0, "end": "late", "speaker": 0}]
    with pytest.raises(projects.ProjectError):
        projects.validate(bad)


def test_validate_rejects_bad_cues(clip):
    bad = body()
    bad["cues"] = [{"id": 0, "start": 0, "end": "x", "lines": ["hi"], "from": 0, "to": 0, "speaker": 0}]
    with pytest.raises(projects.ProjectError):
        projects.validate(bad)
    bad = body()
    bad["cues"] = [{"id": 0, "start": 0, "end": 1, "lines": 5, "from": 0, "to": 0, "speaker": 0}]
    with pytest.raises(projects.ProjectError):
        projects.validate(bad)
    good = body()
    good["cues"] = [{"id": 0, "start": 0, "end": 1, "lines": ["hi"], "from": 0, "to": 0, "speaker": 0}]
    projects.validate(good)


def test_save_is_atomic(clip, tmp_path):
    path = tmp_path / "out.earforge.json"
    projects.save(path, body())
    assert path.is_file()
    assert not [p for p in tmp_path.iterdir() if p.suffix == ".tmp"]


def test_project_path_rules(clip, tmp_path):
    twin = tmp_path / "clip.mp3"
    twin.write_bytes(b"\x00")
    # Stem clash: this file keeps its own full-name project, never the twin's stem project.
    assert projects.project_path(clip) == tmp_path / "clip.wav.earforge.json"
    solo = tmp_path / "solo.wav"
    solo.write_bytes(b"\x00")
    assert projects.project_path(solo) == tmp_path / "solo.earforge.json"


def test_stem_project_stays_with_its_owner(clip, tmp_path):
    # A twin arrives after clip.wav already saved its project beside itself:
    # the stem project belongs to clip.wav and must stay reachable for it.
    twin = tmp_path / "clip.mp3"
    twin.write_bytes(b"\x00")
    mine = body()
    mine["media"]["fingerprint"] = projects.fingerprint(clip)
    projects.save(tmp_path / "clip.earforge.json", mine)
    assert projects.project_path(clip) == tmp_path / "clip.earforge.json"
    assert projects.project_path(twin) == tmp_path / "clip.mp3.earforge.json"


def test_fallback_disambiguates_name_clash(clip, tmp_path, monkeypatch):
    # When the media folder is not writable the project moves to the data dir;
    # a clash there is broken by a hash of the media folder, never overwritten.
    fake = tmp_path / "data"
    monkeypatch.setattr(projects, "data_dir", lambda: fake)
    clash = body()
    clash["media"]["fingerprint"] = "0000"
    projects.save(fake / "clip.earforge.json", clash)
    path = projects._fallback_path(clip, tmp_path / "clip.earforge.json")
    assert path.parent == fake
    assert path.name != "clip.earforge.json"
    assert path.name.endswith(".earforge.json")


def test_routes(clip, tmp_path):
    info = media.refs.register(clip)
    ref = info["ref"]
    url = f"/api/media/{ref}/project"
    assert client.get(url).status_code == 404
    r = client.put(url, content=json.dumps(body()), headers=headers)
    assert r.status_code == 200 and r.json()["revision"] == 1
    stored = tmp_path / "clip.earforge.json"
    assert stored.is_file()
    assert client.get(url).json()["media"]["fingerprint"] == projects.fingerprint(clip)
    conflict = client.put(url, content=json.dumps(body(revision=0)), headers=headers)
    assert conflict.status_code == 409
    again = client.put(
        url, content=json.dumps(body(revision=1)), headers={**headers, "Origin": "http://x"}
    )
    assert again.status_code == 403
    big = client.put(url, content=b"x" * (projects.MAX_BYTES + 1), headers=headers)
    assert big.status_code == 413
