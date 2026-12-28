"""Tests for online sources: SSRF protection, yt-dlp detection, preview rules, and settings."""

from __future__ import annotations

import socket
from pathlib import Path
from unittest.mock import patch

import pytest

from phonomill import online, settings


def test_settings_online_defaults_and_validation():
    validated = settings.validate({})
    assert validated["youtubeEnabled"] is False
    assert validated["ytDlpPath"] == ""
    assert validated["onlineDownloadsDir"] == ""
    assert validated["onlineMaxMb"] == 500
    assert validated["onlineTimeoutSec"] == 600

    with pytest.raises(settings.SettingsError):
        settings.validate({"onlineMaxMb": 1})
    with pytest.raises(settings.SettingsError):
        settings.validate({"onlineTimeoutSec": 5})
    with pytest.raises(settings.SettingsError):
        settings.validate({"youtubeEnabled": "yes"})


@pytest.mark.parametrize(
    "url",
    [
        "file:///etc/passwd",
        "ftp://example.com/audio.mp3",
        "http://127.0.0.1/test.mp3",
        "http://10.0.0.1/test.mp3",
        "http://192.168.1.10/test.mp3",
        "http://169.254.169.254/latest/meta-data/",
        "http://[::1]/test.mp3",
    ],
)
def test_validate_public_url_rejects_unsafe(url: str):
    with pytest.raises(online.UnsafeUrlError):
        online.validate_public_url(url)


def test_validate_public_url_rejects_private_dns_resolution():
    fake_info = [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("192.168.0.5", 443))]
    with patch("phonomill.online.socket.getaddrinfo", return_value=fake_info):
        with pytest.raises(online.UnsafeUrlError):
            online.validate_public_url("https://internal.example.test/feed.xml")


def test_yt_dlp_status_off_has_no_status_to_report():
    with (
        patch("phonomill.online.importlib.util.find_spec", return_value=None),
        patch("phonomill.online.shutil.which", return_value=None),
    ):
        st = online.yt_dlp_status({"youtubeEnabled": False, "ytDlpPath": ""})
        assert st["enabled"] is False
        assert st["available"] is False
        assert st["source"] == "none"
        assert st["hasStatusToReport"] is False


def test_yt_dlp_status_enabled_missing_reports_status():
    with (
        patch("phonomill.online.importlib.util.find_spec", return_value=None),
        patch("phonomill.online.shutil.which", return_value=None),
    ):
        st = online.yt_dlp_status({"youtubeEnabled": True, "ytDlpPath": ""})
        assert st["enabled"] is True
        assert st["available"] is False
        assert st["hasStatusToReport"] is True
        assert "not found" in st["message"].lower()


def test_yt_dlp_status_prefers_python_then_manual_then_path(tmp_path: Path):
    fake_bin = tmp_path / "yt-dlp.exe"
    fake_bin.write_text("stub", encoding="utf-8")

    # Python wins over manual and PATH
    with (
        patch("phonomill.online.importlib.util.find_spec", return_value=object()),
        patch("phonomill.online.shutil.which", return_value="/usr/bin/yt-dlp"),
    ):
        st = online.yt_dlp_status({"youtubeEnabled": True, "ytDlpPath": str(fake_bin)})
        assert st["source"] == "python"
        assert st["available"] is True

    # Manual wins over PATH when Python missing
    with (
        patch("phonomill.online.importlib.util.find_spec", return_value=None),
        patch("phonomill.online.shutil.which", return_value="/usr/bin/yt-dlp"),
    ):
        st = online.yt_dlp_status({"youtubeEnabled": True, "ytDlpPath": str(fake_bin)})
        assert st["source"] == "manual"
        assert st["available"] is True
        assert st["path"] == str(fake_bin)

    # PATH used when neither Python nor manual exists
    with (
        patch("phonomill.online.importlib.util.find_spec", return_value=None),
        patch("phonomill.online.shutil.which", return_value="/usr/bin/yt-dlp"),
    ):
        st = online.yt_dlp_status({"youtubeEnabled": True, "ytDlpPath": ""})
        assert st["source"] == "path"
        assert st["available"] is True


def test_preview_youtube_disabled_by_default():
    res = online._preview_youtube("https://www.youtube.com/watch?v=abc123", {"youtubeEnabled": False}, "ask")
    assert res["code"] == "youtube_disabled"
    assert res["suggestTabCapture"] is True


def test_preview_youtube_asks_playlist_choice_for_video_with_list():
    with patch("phonomill.online.yt_dlp_status", return_value={"enabled": True, "available": True, "source": "python"}):
        res = online._preview_youtube(
            "https://www.youtube.com/watch?v=abc123&list=PLxyz",
            {"youtubeEnabled": True},
            "ask",
        )
        assert res["askPlaylistChoice"] is True
        assert res["isPlaylist"] is False


def test_batch_options_fills_default_model_when_partial():
    from phonomill import batch

    class FakeRuntime:
        selected = {"model": "large-q4", "gpu": False, "half": False, "decoderGpu": False, "threads": 4}

    q = batch.Queue(runtime=FakeRuntime())
    job = {"options": {"diarize": False, "sensitivity": 0.42, "sourceUrl": "https://youtu.be/abc"}}
    opts = q._options(job)
    assert opts["model"] == "large-q4"
    assert opts["diarize"] is False
    assert opts["sensitivity"] == 0.42
    assert opts["sourceUrl"] == "https://youtu.be/abc"
    assert opts["mode"] == "verbatim"
    assert opts["timestamps"] is True
