"""Media references and the /api/media route, without any GUI."""

import mimetypes
import secrets
import wave

import pytest
from fastapi.testclient import TestClient

from phonomill import media
from phonomill.app import app

client = TestClient(app)


@pytest.fixture
def clip(tmp_path):
    path = tmp_path / "clip.wav"
    with wave.open(str(path), "wb") as f:
        f.setnchannels(1)
        f.setsampwidth(2)
        f.setframerate(16000)
        f.writeframes(b"\x01\x02" * 4000)
    return path


def test_register_shape(clip):
    result = media.refs.register(clip)
    assert set(result) == {"ref", "name", "size", "video", "url"}
    assert result["name"] == "clip.wav"
    assert result["video"] is False
    assert result["size"] == clip.stat().st_size
    assert result["url"] == f"/api/media/{result['ref']}"
    assert len(result["ref"]) >= 32
    assert str(clip) not in str(result)


def test_register_video_and_audio(clip, tmp_path):
    movie = tmp_path / "show.mp4"
    movie.write_bytes(b"\x00")
    assert media.refs.register(movie)["video"] is True
    assert media.refs.register(clip)["video"] is False


def test_register_rejects(tmp_path):
    with pytest.raises(ValueError):
        media.refs.register(tmp_path)  # a directory, not a file
    text = tmp_path / "notes.txt"
    text.write_text("hi")
    with pytest.raises(ValueError):
        media.refs.register(text)


def test_resolve_and_revoke(clip):
    ref = media.refs.register(clip)["ref"]
    assert media.refs.resolve(ref) == clip.resolve()
    media.refs.revoke(ref)
    with pytest.raises(KeyError):
        media.refs.resolve(ref)
    with pytest.raises(KeyError):
        media.refs.resolve(secrets.token_urlsafe(32))


def test_resolve_expired_missing(clip):
    ref = media.refs.register(clip)["ref"]
    clip.unlink()
    with pytest.raises(media.Expired):
        media.refs.resolve(ref)


def test_resolve_expired_changed(clip):
    ref = media.refs.register(clip)["ref"]
    clip.write_bytes(clip.read_bytes() + b"\x00")  # size and mtime change
    with pytest.raises(media.Expired):
        media.refs.resolve(ref)


def test_clear(clip):
    ref = media.refs.register(clip)["ref"]
    media.refs.clear()
    with pytest.raises(KeyError):
        media.refs.resolve(ref)


def test_thread_safe(clip):
    from concurrent.futures import ThreadPoolExecutor

    def work():
        for _ in range(50):
            ref = media.refs.register(clip)["ref"]
            media.refs.resolve(ref)
            media.refs.revoke(ref)

    with ThreadPoolExecutor(max_workers=8) as pool:
        for future in [pool.submit(work) for _ in range(8)]:
            future.result()  # re-raises any race into the test


def test_media_route(clip):
    ref = media.refs.register(clip)["ref"]
    res = client.get(f"/api/media/{ref}")
    assert res.status_code == 200
    assert res.content == clip.read_bytes()
    assert res.headers["content-type"] == mimetypes.guess_type(str(clip))[0]
    assert str(clip) not in res.text


def test_media_head(clip):
    ref = media.refs.register(clip)["ref"]
    res = client.head(f"/api/media/{ref}")
    assert res.status_code == 200
    assert res.content == b""
    assert res.headers["content-length"] == str(clip.stat().st_size)


def test_media_ranges(clip):
    ref = media.refs.register(clip)["ref"]
    data = clip.read_bytes()
    res = client.get(f"/api/media/{ref}", headers={"Range": "bytes=0-99"})
    assert res.status_code == 206
    assert res.content == data[:100]
    assert res.headers["content-range"] == f"bytes 0-99/{len(data)}"


def test_media_suffix_range(clip):
    ref = media.refs.register(clip)["ref"]
    data = clip.read_bytes()
    res = client.get(f"/api/media/{ref}", headers={"Range": "bytes=-50"})
    assert res.status_code == 206
    assert res.content == data[-50:]


def test_media_unsatisfiable_range(clip):
    ref = media.refs.register(clip)["ref"]
    res = client.get(f"/api/media/{ref}", headers={"Range": "bytes=999999999999-"})
    assert res.status_code == 416


def test_media_unknown_and_expired(clip):
    assert client.get("/api/media/doesnotexist").status_code == 404
    ref = media.refs.register(clip)["ref"]
    clip.unlink()
    assert client.get(f"/api/media/{ref}").status_code == 410


def test_media_cross_site(clip):
    ref = media.refs.register(clip)["ref"]
    url = f"/api/media/{ref}"
    assert client.get(url, headers={"Origin": "https://foreign.example"}).status_code == 403
    assert client.get(url, headers={"Sec-Fetch-Site": "cross-site"}).status_code == 403
    assert client.get(url, headers={"Sec-Fetch-Site": "same-origin"}).status_code == 200
    assert client.get(url, headers={"Sec-Fetch-Site": "none"}).status_code == 200
