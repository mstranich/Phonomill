"""Online sources: safe SSRF-checked fetching, yt-dlp detection/preview,
Spotify RSS matching, and download management with progress and cancellation."""

from __future__ import annotations

import importlib.util
import ipaddress
import json
import os
import re
import shutil
import socket
import subprocess
import tempfile
import threading
import time
import urllib.parse
import uuid
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any

import httpx

from . import batch, projects

_AUDIO_EXT_RE = re.compile(r"\.(mp3|m4a|aac|mp4|ogg|oga|opus|wav|flac|webm)$", re.IGNORECASE)
_YOUTUBE_HOSTS = {"youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be", "music.youtube.com"}
_SPOTIFY_HOSTS = {"open.spotify.com"}
_UNSAFE_FILENAME = re.compile(r'[<>:"/\\|?*\x00-\x1f]+')
_MAX_REDIRECTS = 5


class UnsafeUrlError(ValueError):
    """Raised when a URL uses a disallowed scheme or resolves to a non-public IP."""


class OnlineError(RuntimeError):
    """Raised when an online preview or download operation fails."""

    def __init__(self, message: str, *, suggest_tab_capture: bool = False, code: str = "error"):
        super().__init__(message)
        self.suggest_tab_capture = suggest_tab_capture
        self.code = code


def _user_downloads_dir() -> Path:
    if os.name == "nt":
        try:
            import ctypes
            from ctypes import wintypes

            class _GUID(ctypes.Structure):
                _fields_ = [
                    ("Data1", wintypes.DWORD),
                    ("Data2", wintypes.WORD),
                    ("Data3", wintypes.WORD),
                    ("Data4", ctypes.c_ubyte * 8),
                ]

            # FOLDERID_Downloads = {374DE290-123F-4565-9164-39C4925E467B}
            fid = _GUID(0x374DE290, 0x123F, 0x4565, (ctypes.c_ubyte * 8)(0x91, 0x64, 0x39, 0xC4, 0x92, 0x5E, 0x46, 0x7B))
            out = ctypes.c_wchar_p()
            hr = ctypes.windll.shell32.SHGetKnownFolderPath(ctypes.byref(fid), 0, None, ctypes.byref(out))
            if hr == 0 and out.value:
                try:
                    return Path(out.value)
                finally:
                    ctypes.windll.ole32.CoTaskMemFree(out)
        except Exception:
            pass
    else:
        xdg_dl = os.environ.get("XDG_DOWNLOAD_DIR")
        if xdg_dl:
            return Path(os.path.expandvars(xdg_dl)).expanduser()
        user_dirs = Path.home() / ".config" / "user-dirs.dirs"
        if user_dirs.is_file():
            try:
                for line in user_dirs.read_text(encoding="utf-8", errors="ignore").splitlines():
                    line = line.strip()
                    if line.startswith("XDG_DOWNLOAD_DIR="):
                        raw = line.split("=", 1)[1].strip().strip('"')
                        raw = raw.replace("$HOME", str(Path.home()))
                        if raw:
                            return Path(raw)
            except OSError:
                pass
    return Path.home() / "Downloads"


def default_downloads_dir() -> Path:
    override = os.environ.get("PHONOMILL_ONLINE_DIR")
    if override:
        return Path(override)
    return _user_downloads_dir()


def _index_path() -> Path:
    override = os.environ.get("PHONOMILL_ONLINE_DIR")
    if override:
        return Path(override) / "online_downloads.json"
    if os.name == "nt":
        base = os.environ.get("LOCALAPPDATA") or os.path.expanduser("~")
        return Path(base) / "Phonomill" / "online_downloads.json"
    base = os.environ.get("XDG_DATA_HOME") or Path.home() / ".local" / "share"
    return Path(base) / "phonomill" / "online_downloads.json"


def _sanitize_filename(name: str, fallback: str = "download") -> str:
    cleaned = _UNSAFE_FILENAME.sub(" ", name or "").strip(" .")
    return (cleaned[:120] or fallback).strip()


def validate_public_url(url: str) -> str:
    """Validate that `url` uses http/https and resolves only to public global IPs."""
    raw = (url or "").strip()
    parsed = urllib.parse.urlsplit(raw)
    if parsed.scheme not in ("http", "https"):
        raise UnsafeUrlError("Only http and https URLs are allowed.")
    host = parsed.hostname
    if not host:
        raise UnsafeUrlError("URL is missing a hostname.")

    # Reject literal private/loopback/link-local IPs immediately.
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        ip = None

    if ip is not None:
        if not ip.is_global:
            raise UnsafeUrlError(f"Address {ip} is not a public network address.")
        return raw

    try:
        infos = socket.getaddrinfo(host, parsed.port or (443 if parsed.scheme == "https" else 80), proto=socket.IPPROTO_TCP)
    except socket.gaierror as exc:
        raise UnsafeUrlError(f"Could not resolve hostname {host}.") from exc

    if not infos:
        raise UnsafeUrlError(f"Could not resolve hostname {host}.")

    for info in infos:
        addr_str = info[4][0]
        try:
            resolved = ipaddress.ip_address(addr_str)
        except ValueError as exc:
            raise UnsafeUrlError(f"Invalid resolved address for {host}.") from exc
        if not resolved.is_global:
            raise UnsafeUrlError(f"Hostname {host} resolves to non-public address {resolved}.")

    return raw


def _safe_request(
    url: str,
    *,
    method: str = "GET",
    timeout: float = 30.0,
    max_bytes: int | None = None,
    headers: dict[str, str] | None = None,
) -> tuple[str, int, dict[str, str], bytes]:
    """Fetch a public URL following up to _MAX_REDIRECTS, validating every hop."""
    current = validate_public_url(url)
    req_headers = {"User-Agent": "Phonomill/1.0"}
    if headers:
        req_headers.update(headers)

    with httpx.Client(follow_redirects=False, timeout=timeout) as client:
        for _ in range(_MAX_REDIRECTS + 1):
            with client.stream(method, current, headers=req_headers) as resp:
                if resp.status_code in (301, 302, 303, 307, 308):
                    location = resp.headers.get("location")
                    if not location:
                        raise OnlineError("Redirect response missing Location header.")
                    next_url = urllib.parse.urljoin(current, location)
                    current = validate_public_url(next_url)
                    continue

                if resp.status_code >= 400:
                    raise OnlineError(f"Remote host answered {resp.status_code}.")

                chunks: list[bytes] = []
                total = 0
                for part in resp.iter_bytes():
                    total += len(part)
                    if max_bytes is not None and total > max_bytes:
                        raise OnlineError(f"Download exceeds size limit ({max_bytes // (1024 * 1024)} MB).")
                    chunks.append(part)

                resp_headers = {k.lower(): v for k, v in resp.headers.items()}
                return current, resp.status_code, resp_headers, b"".join(chunks)

    raise OnlineError("Too many redirects.")


def fetch_rss_or_audio(url: str, settings: dict[str, Any] | None = None) -> dict[str, Any]:
    """Safe server-side proxy helper for CORS-blocked RSS feeds or small audio probes."""
    cfg = settings or {}
    timeout = float(cfg.get("onlineTimeoutSec", 60))
    max_bytes = int(cfg.get("onlineMaxMb", 500)) * 1024 * 1024
    final_url, status, headers, data = _safe_request(url, timeout=min(timeout, 60.0), max_bytes=max_bytes)
    content_type = headers.get("content-type", "application/octet-stream")
    return {
        "url": final_url,
        "status": status,
        "contentType": content_type,
        "body": data,
    }


def classify_url(url: str) -> str:
    """Classify a pasted URL into youtube, spotify, audio, or rss."""
    parsed = urllib.parse.urlsplit((url or "").strip())
    host = (parsed.hostname or "").lower()
    if host in _YOUTUBE_HOSTS or host.endswith(".youtube.com"):
        return "youtube"
    if host in _SPOTIFY_HOSTS:
        return "spotify"
    if _AUDIO_EXT_RE.search(parsed.path or ""):
        return "audio"
    return "rss"


def _has_playlist_param(url: str) -> tuple[bool, bool]:
    """Return (is_pure_playlist, video_with_list) for a YouTube URL."""
    parsed = urllib.parse.urlsplit((url or "").strip())
    qs = urllib.parse.parse_qs(parsed.query)
    has_list = bool(qs.get("list"))
    is_playlist_path = parsed.path.rstrip("/").endswith("/playlist")
    if is_playlist_path and has_list:
        return True, False
    has_video = bool(qs.get("v")) or (parsed.hostname or "").lower() == "youtu.be"
    return False, (has_video and has_list)


def _strip_list_param(url: str) -> str:
    parsed = urllib.parse.urlsplit(url)
    qs = urllib.parse.parse_qs(parsed.query, keep_blank_values=True)
    qs.pop("list", None)
    qs.pop("index", None)
    new_query = urllib.parse.urlencode(qs, doseq=True)
    return urllib.parse.urlunsplit((parsed.scheme, parsed.netloc, parsed.path, new_query, parsed.fragment))


def yt_dlp_status(settings: dict[str, Any] | None = None, *, last_error: str | None = None, active_count: int = 0) -> dict[str, Any]:
    """Detect yt-dlp in order: Python library -> manual path -> PATH."""
    cfg = settings or {}
    enabled = bool(cfg.get("youtubeEnabled", False))
    manual_path = str(cfg.get("ytDlpPath", "") or "").strip()

    source = "none"
    version: str | None = None
    path: str | None = None
    available = False

    # 1. Python library
    spec = importlib.util.find_spec("yt_dlp")
    if spec is not None:
        source = "python"
        available = True
        try:
            import yt_dlp  # type: ignore[import-not-found]

            ver_mod = getattr(yt_dlp, "version", None)
            version = getattr(ver_mod, "__version__", None)
        except Exception:  # noqa: BLE001
            version = None
    # 2. Manual path in Settings
    elif manual_path and Path(manual_path).is_file():
        source = "manual"
        available = True
        path = manual_path
    # 3. Binary on PATH
    else:
        found = shutil.which("yt-dlp")
        if found:
            source = "path"
            available = True
            path = found

    message = ""
    has_status = False
    if last_error:
        message = last_error
        has_status = True
    elif active_count > 0:
        message = f"Downloading {active_count} item(s)"
        has_status = True
    elif enabled and not available:
        message = "YouTube is enabled, but yt-dlp was not found. Install it (`uv pip install yt-dlp`) or set a manual path in Settings."
        has_status = True

    return {
        "enabled": enabled,
        "available": available,
        "source": source,
        "version": version,
        "path": path,
        "message": message,
        "hasStatusToReport": has_status,
    }


def _yt_dlp_extract_json(url: str, status: dict[str, Any], *, flat_playlist: bool = False, timeout: float = 45.0) -> dict[str, Any]:
    if status["source"] == "python":
        import yt_dlp  # type: ignore[import-not-found]

        opts: dict[str, Any] = {
            "quiet": True,
            "no_warnings": True,
            "skip_download": True,
        }
        if flat_playlist:
            opts["extract_flat"] = "in_playlist"
        else:
            opts["noplaylist"] = True
        with yt_dlp.YoutubeDL(opts) as ydl:
            info = ydl.extract_info(url, download=False)
            if not isinstance(info, dict):
                raise OnlineError("Could not read metadata from YouTube.", suggest_tab_capture=True)
            return info

    exe = status.get("path")
    if not exe:
        raise OnlineError("yt-dlp is not available.", suggest_tab_capture=True, code="yt_dlp_missing")

    cmd = [exe, "--dump-single-json", "--skip-download", "--no-warnings"]
    if flat_playlist:
        cmd.append("--flat-playlist")
    else:
        cmd.append("--no-playlist")
    cmd.append(url)
    try:
        proc = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            timeout=timeout,
            check=False,
            **({"creationflags": subprocess.CREATE_NO_WINDOW} if os.name == "nt" else {}),
        )
    except subprocess.TimeoutExpired as exc:
        raise OnlineError("Timed out reading YouTube metadata.", suggest_tab_capture=True) from exc
    if proc.returncode != 0:
        err = (proc.stderr or proc.stdout or "yt-dlp failed").splitlines()[0][:200]
        raise OnlineError(err, suggest_tab_capture=True)
    return json.loads(proc.stdout)


def _preview_youtube(url: str, settings: dict[str, Any], playlist_mode: str) -> dict[str, Any]:
    status = yt_dlp_status(settings)
    if not status["enabled"]:
        return {
            "source": "youtube",
            "url": url,
            "error": "YouTube downloads are turned off by default. Enable yt-dlp in Settings only for content you own or may download.",
            "code": "youtube_disabled",
            "suggestTabCapture": True,
        }
    if not status["available"]:
        return {
            "source": "youtube",
            "url": url,
            "error": "yt-dlp was not found. Install the Python package (`uv pip install yt-dlp`), put `yt-dlp` on PATH, or set its path in Settings.",
            "code": "yt_dlp_missing",
            "suggestTabCapture": True,
        }

    is_pure_playlist, video_with_list = _has_playlist_param(url)
    if video_with_list and playlist_mode == "ask":
        return {
            "source": "youtube",
            "url": url,
            "askPlaylistChoice": True,
            "isPlaylist": False,
            "title": "YouTube link includes a playlist",
            "message": "This URL points to a video inside a playlist. Download just this video or the full playlist?",
            "items": [],
        }

    treat_as_playlist = is_pure_playlist or (video_with_list and playlist_mode == "playlist")
    target_url = _strip_list_param(url) if (video_with_list and playlist_mode == "single") else url

    try:
        info = _yt_dlp_extract_json(target_url, status, flat_playlist=treat_as_playlist)
    except OnlineError as exc:
        return {
            "source": "youtube",
            "url": url,
            "error": str(exc),
            "code": exc.code,
            "suggestTabCapture": True,
        }
    except Exception as exc:  # noqa: BLE001
        return {
            "source": "youtube",
            "url": url,
            "error": str(exc).splitlines()[0][:200],
            "suggestTabCapture": True,
        }

    if treat_as_playlist or info.get("_type") == "playlist":
        entries = info.get("entries") or []
        items = []
        for entry in entries:
            if not isinstance(entry, dict):
                continue
            item_url = entry.get("url") or (f"https://www.youtube.com/watch?v={entry['id']}" if entry.get("id") else None)
            if not item_url:
                continue
            items.append(
                {
                    "id": entry.get("id") or item_url,
                    "title": entry.get("title") or "Untitled video",
                    "url": item_url,
                    "durationSec": entry.get("duration"),
                    "channel": entry.get("uploader") or entry.get("channel") or info.get("uploader") or "",
                }
            )
        return {
            "source": "youtube",
            "url": url,
            "isPlaylist": True,
            "title": info.get("title") or "YouTube playlist",
            "channel": info.get("uploader") or info.get("channel") or "",
            "thumbnail": info.get("thumbnail"),
            "items": items,
        }

    return {
        "source": "youtube",
        "url": target_url,
        "isPlaylist": False,
        "title": info.get("title") or "YouTube video",
        "channel": info.get("uploader") or info.get("channel") or "",
        "durationSec": info.get("duration"),
        "thumbnail": info.get("thumbnail"),
        "items": [],
    }


def _preview_spotify(url: str, settings: dict[str, Any]) -> dict[str, Any]:
    """Match a Spotify link against public Apple/iTunes podcast RSS feeds without DRM bypass."""
    title = ""
    try:
        oembed_url = f"https://open.spotify.com/oembed?url={urllib.parse.quote(url, safe='')}"
        _, _, _, body = _safe_request(oembed_url, timeout=15.0, max_bytes=1024 * 1024)
        data = json.loads(body.decode("utf-8", errors="replace"))
        title = str(data.get("title") or "").strip()
    except Exception:  # noqa: BLE001
        title = ""

    if not title:
        return {
            "source": "spotify",
            "url": url,
            "title": "Spotify link",
            "noMatch": True,
            "suggestTabCapture": True,
            "message": "Could not read public episode details from Spotify. Use tab capture instead.",
            "matches": [],
        }

    try:
        q = urllib.parse.urlencode({"media": "podcast", "entity": "podcastEpisode", "limit": "5", "term": title})
        search_url = f"https://itunes.apple.com/search?{q}"
        _, _, _, body = _safe_request(search_url, timeout=15.0, max_bytes=2 * 1024 * 1024)
        results = json.loads(body.decode("utf-8", errors="replace")).get("results") or []
    except Exception:  # noqa: BLE001
        results = []

    matches = [
        {
            "title": r.get("trackName") or "Untitled episode",
            "podcast": r.get("collectionName") or "",
            "url": r.get("episodeUrl"),
            "artwork": r.get("artworkUrl100") or r.get("artworkUrl60"),
            "durationSec": (r.get("trackTimeMillis") or 0) / 1000 if r.get("trackTimeMillis") else None,
            "date": r.get("releaseDate"),
        }
        for r in results
        if r.get("episodeUrl")
    ]
    return {
        "source": "spotify",
        "url": url,
        "title": title,
        "isPlaylist": False,
        "matches": matches,
        "noMatch": len(matches) == 0,
        "suggestTabCapture": len(matches) == 0,
        "message": (
            "Confirm a matching public RSS episode below."
            if matches
            else "No matching episode was found in public RSS feeds. Use tab capture instead."
        ),
    }


def _parse_rss_duration(value: str | None) -> float | None:
    if not value:
        return None
    parts = value.strip().split(":")
    try:
        total = 0.0
        for p in parts:
            total = total * 60.0 + float(p)
        return total if total > 0 else None
    except ValueError:
        return None


def _preview_rss_or_audio(url: str, settings: dict[str, Any]) -> dict[str, Any]:
    kind = classify_url(url)
    final_url = validate_public_url(url)
    if kind == "audio":
        name = Path(urllib.parse.urlsplit(final_url).path).name or "audio"
        return {
            "source": "audio",
            "url": final_url,
            "isPlaylist": False,
            "title": urllib.parse.unquote(name),
            "items": [],
        }

    _, _, headers, data = _safe_request(final_url, timeout=20.0, max_bytes=10 * 1024 * 1024)
    ctype = headers.get("content-type", "")
    if ctype.startswith("audio/") or ctype.startswith("video/"):
        name = Path(urllib.parse.urlsplit(final_url).path).name or "media"
        return {
            "source": "audio",
            "url": final_url,
            "isPlaylist": False,
            "title": urllib.parse.unquote(name),
            "items": [],
        }

    try:
        root = ET.fromstring(data)
    except ET.ParseError as exc:
        raise OnlineError("That address is not a valid RSS feed or audio file.") from exc

    channel = root.find("channel")
    if channel is None:
        raise OnlineError("That address is not a valid podcast RSS feed.")

    ns = {"itunes": "http://www.itunes.com/dtds/podcast-1.0.dtd"}
    title = (channel.findtext("title") or "Podcast feed").strip()
    author = (channel.findtext("itunes:author", namespaces=ns) or "").strip()
    art_el = channel.find("image/url")
    itunes_img = channel.find("itunes:image", namespaces=ns)
    artwork = (art_el.text.strip() if art_el is not None and art_el.text else None) or (
        itunes_img.attrib.get("href") if itunes_img is not None else None
    )

    episodes = []
    for item in channel.findall("item"):
        enc = item.find("enclosure")
        ep_url = enc.attrib.get("url") if enc is not None else None
        if not ep_url:
            continue
        episodes.append(
            {
                "id": ep_url,
                "title": (item.findtext("title") or "Untitled").strip(),
                "url": ep_url,
                "date": item.findtext("pubDate") or None,
                "durationSec": _parse_rss_duration(item.findtext("itunes:duration", namespaces=ns)),
                "channel": title,
            }
        )

    return {
        "source": "rss",
        "url": final_url,
        "isPlaylist": len(episodes) > 1,
        "title": title,
        "channel": author,
        "thumbnail": artwork,
        "items": episodes,
    }


def search_youtube(query: str, settings: dict[str, Any], limit: int = 10) -> dict[str, Any]:
    """Search YouTube videos via yt-dlp (`ytsearchN:`) when enabled and available."""
    term = (query or "").strip()
    if not term:
        return {"source": "youtube", "query": "", "results": []}

    status = yt_dlp_status(settings)
    if not status["enabled"]:
        return {
            "source": "youtube",
            "query": term,
            "error": "YouTube downloads are turned off by default. Enable yt-dlp in Settings only for content you own or may download.",
            "code": "youtube_disabled",
            "suggestTabCapture": True,
            "results": [],
        }
    if not status["available"]:
        return {
            "source": "youtube",
            "query": term,
            "error": "yt-dlp was not found. Install the Python package (`uv pip install yt-dlp`), put `yt-dlp` on PATH, or set its path in Settings.",
            "code": "yt_dlp_missing",
            "suggestTabCapture": True,
            "results": [],
        }

    try:
        info = _yt_dlp_extract_json(f"ytsearch{limit}:{term}", status, flat_playlist=True)
    except OnlineError as exc:
        return {
            "source": "youtube",
            "query": term,
            "error": str(exc),
            "code": exc.code,
            "suggestTabCapture": True,
            "results": [],
        }
    except Exception as exc:  # noqa: BLE001
        return {
            "source": "youtube",
            "query": term,
            "error": str(exc).splitlines()[0][:200],
            "suggestTabCapture": True,
            "results": [],
        }

    entries = info.get("entries") or []
    results = []
    for entry in entries:
        if not isinstance(entry, dict):
            continue
        vid_id = entry.get("id")
        item_url = entry.get("url") or (f"https://www.youtube.com/watch?v={vid_id}" if vid_id else None)
        if not item_url:
            continue
        thumbs = entry.get("thumbnails") or []
        thumb = entry.get("thumbnail") or (thumbs[-1].get("url") if thumbs and isinstance(thumbs[-1], dict) else None)
        results.append(
            {
                "id": vid_id or item_url,
                "title": entry.get("title") or "Untitled video",
                "url": item_url,
                "channel": entry.get("uploader") or entry.get("channel") or "",
                "durationSec": entry.get("duration"),
                "thumbnail": thumb,
            }
        )
    return {"source": "youtube", "query": term, "results": results}


def preview_url(url: str, settings: dict[str, Any], playlist_mode: str = "ask") -> dict[str, Any]:
    raw = (url or "").strip()
    if not raw:
        raise OnlineError("Please paste a URL.")
    validate_public_url(raw)
    source = classify_url(raw)
    if source == "youtube":
        return _preview_youtube(raw, settings, playlist_mode)
    if source == "spotify":
        return _preview_spotify(raw, settings)
    return _preview_rss_or_audio(raw, settings)


class OnlineDownloadManager:
    """Tracks active/completed online downloads, cancellation, and storage used."""

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._jobs: list[dict[str, Any]] = []
        self._cancels: dict[str, threading.Event] = {}
        self._last_error: str | None = None
        self._loaded = False

    def _ensure_loaded(self) -> None:
        if self._loaded:
            return
        self._loaded = True
        idx = _index_path()
        try:
            body = json.loads(idx.read_text(encoding="utf-8"))
            if isinstance(body, list):
                for item in body:
                    if isinstance(item, dict):
                        if item.get("status") == "downloading":
                            item["status"] = "cancelled"
                        self._jobs.append(item)
        except (OSError, ValueError):
            pass

    def _save_index(self) -> None:
        idx = _index_path()
        idx.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp = tempfile.mkstemp(dir=idx.parent, prefix=".online-", suffix=".tmp")
        try:
            with os.fdopen(fd, "w", encoding="utf-8", newline="") as fh:
                json.dump(self._jobs, fh, ensure_ascii=False)
                fh.flush()
            os.replace(tmp, idx)
        except OSError:
            try:
                os.unlink(tmp)
            except OSError:
                pass

    def storage_summary(self, settings: dict[str, Any] | None = None) -> dict[str, Any]:
        cfg = settings or {}
        override = str(cfg.get("onlineDownloadsDir", "") or "").strip()
        target_dir = Path(override) if override else default_downloads_dir()
        seen: set[str] = set()
        used = 0
        count = 0
        with self._lock:
            self._ensure_loaded()
            job_files = [f for j in self._jobs for f in (j.get("files") or []) if isinstance(f, str)]
        for raw_path in job_files:
            if raw_path in seen:
                continue
            seen.add(raw_path)
            p = Path(raw_path)
            if p.is_file():
                try:
                    used += p.stat().st_size
                    count += 1
                except OSError:
                    pass
        return {
            "downloadsDir": str(target_dir),
            "usedBytes": used,
            "fileCount": count,
        }

    def status(self, settings: dict[str, Any] | None = None) -> dict[str, Any]:
        with self._lock:
            self._ensure_loaded()
            active = sum(1 for j in self._jobs if j.get("status") == "downloading")
            last_err = self._last_error
        yt = yt_dlp_status(settings, last_error=last_err, active_count=active)
        return {
            "ytDlp": yt,
            "hasStatusToReport": yt["hasStatusToReport"],
            "storage": self.storage_summary(settings),
        }

    def list_jobs(self, settings: dict[str, Any] | None = None) -> dict[str, Any]:
        with self._lock:
            self._ensure_loaded()
            items = list(reversed(self._jobs))
        return {
            "downloads": items,
            "storage": self.storage_summary(settings),
        }

    def cancel(self, job_id: str) -> bool:
        with self._lock:
            ev = self._cancels.get(job_id)
            if ev is not None:
                ev.set()
            job = next((j for j in self._jobs if j["id"] == job_id), None)
            if job is None:
                return False
            if job.get("status") == "downloading":
                job["status"] = "cancelled"
                self._save_index()
            return True

    def clear_finished(self) -> int:
        with self._lock:
            self._ensure_loaded()
            before = len(self._jobs)
            self._jobs = [j for j in self._jobs if j.get("status") == "downloading"]
            removed = before - len(self._jobs)
            if removed:
                self._save_index()
            return removed

    def remove(self, job_id: str) -> bool:
        with self._lock:
            self._ensure_loaded()
            job = next((j for j in self._jobs if j["id"] == job_id), None)
            if job is None or job.get("status") == "downloading":
                return False
            self._jobs = [j for j in self._jobs if j["id"] != job_id]
            self._save_index()
            return True

    def open_download(self, job_id: str) -> dict[str, Any] | None:
        from .media import refs

        with self._lock:
            self._ensure_loaded()
            job = next((j for j in self._jobs if j["id"] == job_id), None)
        if not job or job.get("status") != "completed":
            return None
        files = job.get("files") or []
        if not files:
            return None
        try:
            return refs.register(files[0])
        except (KeyError, ValueError, OSError):
            return None

    def start_download(self, payload: dict[str, Any], settings: dict[str, Any]) -> dict[str, Any]:
        url = str(payload.get("url") or "").strip()
        if not url:
            raise OnlineError("Missing source URL.")
        validate_public_url(url)

        mode = str(payload.get("mode") or "batch")  # "editor" | "batch"
        fmt = str(payload.get("format") or "audio")  # "audio" | "video"
        items = payload.get("items") or []
        is_multi = isinstance(items, list) and len(items) > 1
        if is_multi and mode == "editor":
            raise OnlineError("Multiple items must be sent to Batch.")

        dest_dir_raw = str(payload.get("destinationDir") or settings.get("onlineDownloadsDir") or "").strip()
        dest_dir = Path(dest_dir_raw) if dest_dir_raw else default_downloads_dir()
        filename = str(payload.get("filename") or "").strip()
        title = str(payload.get("title") or url).strip()
        source = str(payload.get("source") or classify_url(url))

        batch_opts = payload.get("batchOptions") or {}
        if not isinstance(batch_opts, dict):
            batch_opts = {}

        job_id = uuid.uuid4().hex[:12]
        cancel_ev = threading.Event()
        job: dict[str, Any] = {
            "id": job_id,
            "title": title,
            "url": url,
            "source": source,
            "mode": mode,
            "format": fmt,
            "status": "downloading",
            "percent": 0,
            "downloadedBytes": 0,
            "totalBytes": 0,
            "currentItem": 1,
            "totalItems": len(items) if isinstance(items, list) and len(items) > 0 else 1,
            "destinationDir": str(dest_dir),
            "files": [],
            "error": None,
            "suggestTabCapture": False,
            "createdAt": int(time.time()),
        }

        with self._lock:
            self._ensure_loaded()
            self._jobs.append(job)
            self._cancels[job_id] = cancel_ev
            self._last_error = None
            self._save_index()

        thread = threading.Thread(
            target=self._run_job,
            args=(job, cancel_ev, settings, dest_dir, filename, items, batch_opts),
            daemon=True,
        )
        thread.start()
        return dict(job)

    def _run_job(
        self,
        job: dict[str, Any],
        cancel_ev: threading.Event,
        settings: dict[str, Any],
        dest_dir: Path,
        filename: str,
        items: list[dict[str, Any]],
        batch_opts: dict[str, Any],
    ) -> None:
        dest_dir.mkdir(parents=True, exist_ok=True)
        targets = items if isinstance(items, list) and len(items) > 0 else [{"url": job["url"], "title": job["title"]}]
        max_bytes = int(settings.get("onlineMaxMb", 500)) * 1024 * 1024
        timeout_sec = float(settings.get("onlineTimeoutSec", 600))
        saved_files: list[str] = []

        try:
            for idx, entry in enumerate(targets, start=1):
                if cancel_ev.is_set():
                    raise OnlineError("Download cancelled.")
                entry_url = str(entry.get("url") or job["url"])
                entry_title = str(entry.get("title") or job["title"])
                entry_source = classify_url(entry_url)
                with self._lock:
                    job["currentItem"] = idx
                    job["totalItems"] = len(targets)

                if entry_source == "youtube":
                    out_path = self._download_youtube_item(
                        job, cancel_ev, settings, dest_dir, entry_url, entry_title, filename if len(targets) == 1 else ""
                    )
                else:
                    out_path = self._download_http_item(
                        job, cancel_ev, dest_dir, entry_url, entry_title, filename if len(targets) == 1 else "", max_bytes, timeout_sec
                    )

                saved_files.append(str(out_path))
                self._write_project_stub(out_path, entry_url)

                if job["mode"] == "batch":
                    want_srt = bool(batch_opts.get("exportSrt", True))
                    formats = ("srt", "project") if want_srt else ("project",)
                    opts: dict[str, Any] = {}
                    if batch_opts.get("model"):
                        opts["model"] = str(batch_opts["model"])
                    if batch_opts.get("diarize") is not None:
                        opts["diarize"] = bool(batch_opts.get("diarize", False))
                    if batch_opts.get("sensitivity") is not None:
                        opts["sensitivity"] = float(batch_opts["sensitivity"])
                    if entry_url:
                        opts["sourceUrl"] = entry_url
                    batch.queue.add_with_policy(
                        [str(out_path)],
                        formats=formats,
                        output_dir=str(dest_dir),
                        options=opts or None,
                    )

            with self._lock:
                job["status"] = "completed"
                job["percent"] = 100
                job["files"] = saved_files
                self._cancels.pop(job["id"], None)
                self._save_index()
        except Exception as exc:  # noqa: BLE001
            msg = str(exc).splitlines()[0][:240]
            with self._lock:
                if cancel_ev.is_set():
                    job["status"] = "cancelled"
                else:
                    job["status"] = "failed"
                    job["error"] = msg
                    job["suggestTabCapture"] = getattr(exc, "suggest_tab_capture", False)
                    self._last_error = msg
                self._cancels.pop(job["id"], None)
                self._save_index()

    def _download_http_item(
        self,
        job: dict[str, Any],
        cancel_ev: threading.Event,
        dest_dir: Path,
        url: str,
        title: str,
        filename: str,
        max_bytes: int,
        timeout_sec: float,
    ) -> Path:
        current = validate_public_url(url)
        ext = Path(urllib.parse.urlsplit(current).path).suffix or ".mp3"
        base_name = _sanitize_filename(filename or title, "audio")
        if filename and Path(filename).suffix:
            out_path = dest_dir / _sanitize_filename(filename, "audio" + ext)
        else:
            out_path = dest_dir / f"{base_name}{ext}"

        with httpx.Client(follow_redirects=False, timeout=timeout_sec) as client:
            for _ in range(_MAX_REDIRECTS + 1):
                with client.stream("GET", current, headers={"User-Agent": "Phonomill/1.0"}) as resp:
                    if resp.status_code in (301, 302, 303, 307, 308):
                        loc = resp.headers.get("location")
                        if not loc:
                            raise OnlineError("Redirect missing Location header.")
                        current = validate_public_url(urllib.parse.urljoin(current, loc))
                        continue
                    if resp.status_code >= 400:
                        raise OnlineError(f"Host answered {resp.status_code}.", suggest_tab_capture=True)

                    total = int(resp.headers.get("content-length") or 0)
                    got = 0
                    tmp_path = out_path.with_suffix(out_path.suffix + ".part")
                    try:
                        with tmp_path.open("wb") as fh:
                            for chunk in resp.iter_bytes():
                                if cancel_ev.is_set():
                                    raise OnlineError("Download cancelled.")
                                got += len(chunk)
                                if got > max_bytes:
                                    raise OnlineError("Download exceeds configured size limit.")
                                fh.write(chunk)
                                pct = int(min(99, (got / total) * 100)) if total > 0 else 0
                                with self._lock:
                                    job["downloadedBytes"] = got
                                    job["totalBytes"] = total
                                    job["percent"] = pct
                        os.replace(tmp_path, out_path)
                        return out_path
                    except Exception:
                        if tmp_path.exists():
                            try:
                                tmp_path.unlink()
                            except OSError:
                                pass
                        raise

        raise OnlineError("Too many redirects.")

    def _download_youtube_item(
        self,
        job: dict[str, Any],
        cancel_ev: threading.Event,
        settings: dict[str, Any],
        dest_dir: Path,
        url: str,
        title: str,
        filename: str,
    ) -> Path:
        status = yt_dlp_status(settings)
        if not status["enabled"]:
            raise OnlineError("YouTube downloads are disabled in Settings.", suggest_tab_capture=True, code="youtube_disabled")
        if not status["available"]:
            raise OnlineError("yt-dlp was not found.", suggest_tab_capture=True, code="yt_dlp_missing")

        base_name = _sanitize_filename(Path(filename).stem if filename else title, "youtube")
        out_tmpl = str(dest_dir / f"{base_name}.%(ext)s")
        want_video = job.get("format") == "video"

        if status["source"] == "python":
            import yt_dlp  # type: ignore[import-not-found]

            def hook(d: dict[str, Any]) -> None:
                if cancel_ev.is_set():
                    raise OnlineError("Download cancelled.")
                if d.get("status") == "downloading":
                    got = int(d.get("downloaded_bytes") or 0)
                    total = int(d.get("total_bytes") or d.get("total_bytes_estimate") or 0)
                    pct = int(min(99, (got / total) * 100)) if total > 0 else 0
                    with self._lock:
                        job["downloadedBytes"] = got
                        job["totalBytes"] = total
                        job["percent"] = pct

            opts: dict[str, Any] = {
                "outtmpl": out_tmpl,
                "noplaylist": True,
                "quiet": True,
                "no_warnings": True,
                "progress_hooks": [hook],
                "format": "bestvideo+bestaudio/best" if want_video else "bestaudio/best",
            }
            with yt_dlp.YoutubeDL(opts) as ydl:
                info = ydl.extract_info(url, download=True)
                prepared = ydl.prepare_filename(info)
                return Path(prepared)

        exe = status["path"]
        cmd = [
            exe,
            "--no-playlist",
            "--newline",
            "--progress",
            "-o",
            out_tmpl,
            "-f",
            "bestvideo+bestaudio/best" if want_video else "bestaudio/best",
            url,
        ]
        pct_re = re.compile(r"\[download\]\s+(\d+(?:\.\d+)?)%")
        proc = subprocess.Popen(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            encoding="utf-8",
            errors="replace",
            **({"creationflags": subprocess.CREATE_NO_WINDOW} if os.name == "nt" else {}),
        )
        last_line = ""
        try:
            if proc.stdout is not None:
                for line in proc.stdout:
                    if cancel_ev.is_set():
                        proc.terminate()
                        raise OnlineError("Download cancelled.")
                    stripped = line.strip()
                    if stripped:
                        last_line = stripped
                    m = pct_re.search(stripped)
                    if m:
                        pct = int(min(99, float(m.group(1))))
                        with self._lock:
                            job["percent"] = pct
            ret = proc.wait(timeout=float(settings.get("onlineTimeoutSec", 600)))
        except subprocess.TimeoutExpired as exc:
            proc.terminate()
            raise OnlineError("Download timed out.", suggest_tab_capture=True) from exc
        if ret != 0:
            raise OnlineError(last_line[:200] or "yt-dlp download failed", suggest_tab_capture=True)
        matches = sorted(dest_dir.glob(f"{base_name}.*"), key=lambda p: p.stat().st_mtime, reverse=True)
        for match in matches:
            if not match.name.endswith(".phonomill.json"):
                return match
        raise OnlineError("Downloaded file could not be located.")

    def _write_project_stub(self, media_path: Path, source_url: str) -> None:
        proj_path = projects.project_path(media_path)
        if proj_path.is_file():
            return
        try:
            doc = projects.build(
                {
                    "version": 1,
                    "revision": 0,
                    "words": [],
                    "speakers": [],
                    "sourceUrl": source_url,
                },
                media_path,
                1,
            )
            projects.save(proj_path, doc)
        except Exception:  # noqa: BLE001 - project stub is best-effort
            pass


downloads = OnlineDownloadManager()
