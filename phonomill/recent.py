"""Persistent recent files and projects index stored atomically on disk."""

from __future__ import annotations

import hashlib
import json
import os
import tempfile
import threading
import time
from pathlib import Path

from . import projects

VERSION = 1
MAX_ITEMS = 50


def default_recent_path() -> Path:
    env = os.environ.get("PHONOMILL_RECENT")
    if env:
        return Path(env)
    if os.name == "nt":
        base = os.environ.get("LOCALAPPDATA") or str(Path.home() / "AppData" / "Local")
        return Path(base) / "Phonomill" / "recent.json"
    base = os.environ.get("XDG_DATA_HOME") or str(Path.home() / ".local" / "share")
    return Path(base) / "phonomill" / "recent.json"


def _normalize_path(path: Path | str) -> str:
    return os.path.normcase(os.path.abspath(str(path)))


def entry_id(media_path: Path | str) -> str:
    return hashlib.sha256(_normalize_path(media_path).encode("utf-8")).hexdigest()[:16]


def _public_view(entry: dict) -> dict:
    media_path = entry.get("mediaPath") or ""
    project_path = entry.get("projectPath") or ""
    media_exists = bool(media_path) and Path(media_path).is_file()
    if project_path:
        project_exists = Path(project_path).is_file()
    elif media_path:
        try:
            project_exists = projects.project_path(Path(media_path)).is_file()
        except OSError:
            project_exists = False
    else:
        project_exists = False
    return {
        "id": entry["id"],
        "name": entry.get("name") or Path(media_path).name,
        "durationSec": entry.get("durationSec"),
        "openedAt": entry.get("openedAt", 0),
        "complete": bool(entry.get("complete", False)),
        "speakerCount": int(entry.get("speakerCount", 1) or 1),
        "mediaExists": media_exists,
        "projectExists": project_exists,
    }


class RecentStore:
    """Thread-safe, atomically persisted index of recent media and project files."""

    def __init__(self, path: Path | None = None) -> None:
        self._path = path
        self._lock = threading.Lock()

    @property
    def path(self) -> Path:
        return self._path if self._path is not None else default_recent_path()

    def _read_locked(self) -> list[dict]:
        path = self.path
        if not path.is_file():
            return []
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return []
        if not isinstance(raw, dict) or raw.get("version") != VERSION:
            return []
        items = raw.get("items")
        if not isinstance(items, list):
            return []
        return [item for item in items if isinstance(item, dict) and isinstance(item.get("id"), str)]

    def _write_locked(self, items: list[dict]) -> None:
        path = self.path
        path.parent.mkdir(parents=True, exist_ok=True)
        trimmed = sorted(items, key=lambda x: int(x.get("openedAt") or 0), reverse=True)[:MAX_ITEMS]
        payload = json.dumps({"version": VERSION, "items": trimmed}, indent=2, ensure_ascii=False)
        fd, tmp = tempfile.mkstemp(prefix=".recent-", suffix=".tmp", dir=path.parent)
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as handle:
                handle.write(payload)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(tmp, path)
        except Exception:
            try:
                os.unlink(tmp)
            except OSError:
                pass
            raise

    def list_items(self) -> list[dict]:
        with self._lock:
            items = self._read_locked()
        items.sort(key=lambda x: int(x.get("openedAt") or 0), reverse=True)
        return [_public_view(item) for item in items]

    def get_entry(self, item_id: str) -> dict | None:
        with self._lock:
            for item in self._read_locked():
                if item.get("id") == item_id:
                    return dict(item)
        return None

    def record(
        self,
        media_path: Path | str,
        *,
        project_path: Path | str | None = None,
        duration_sec: float | None = None,
        complete: bool | None = None,
        speaker_count: int | None = None,
    ) -> dict:
        abs_media = os.path.abspath(str(media_path))
        item_id = entry_id(abs_media)
        now_ms = int(time.time() * 1000)
        with self._lock:
            items = self._read_locked()
            existing = next((it for it in items if it.get("id") == item_id), None)
            if existing is None:
                entry = {
                    "id": item_id,
                    "name": Path(abs_media).name,
                    "mediaPath": abs_media,
                    "projectPath": os.path.abspath(str(project_path)) if project_path else None,
                    "durationSec": float(duration_sec) if duration_sec is not None else None,
                    "openedAt": now_ms,
                    "complete": bool(complete) if complete is not None else False,
                    "speakerCount": int(speaker_count) if speaker_count is not None else 1,
                }
                items.append(entry)
            else:
                entry = existing
                entry["name"] = Path(abs_media).name
                entry["mediaPath"] = abs_media
                entry["openedAt"] = now_ms
                if project_path is not None:
                    entry["projectPath"] = os.path.abspath(str(project_path))
                if duration_sec is not None:
                    entry["durationSec"] = float(duration_sec)
                if complete is not None:
                    entry["complete"] = bool(complete)
                if speaker_count is not None:
                    entry["speakerCount"] = int(speaker_count)
            self._write_locked(items)
            return _public_view(entry)

    def relocate(
        self,
        item_id: str,
        new_media_path: Path | str,
        project_path: Path | str | None = None,
    ) -> dict | None:
        abs_media = os.path.abspath(str(new_media_path))
        now_ms = int(time.time() * 1000)
        with self._lock:
            items = self._read_locked()
            target = next((it for it in items if it.get("id") == item_id), None)
            if target is None:
                return None
            target["name"] = Path(abs_media).name
            target["mediaPath"] = abs_media
            if project_path is not None:
                target["projectPath"] = os.path.abspath(str(project_path))
            else:
                target["projectPath"] = os.path.abspath(str(projects.project_path(Path(abs_media))))
            target["openedAt"] = now_ms
            self._write_locked(items)
            return _public_view(target)

    def remove(self, item_id: str) -> bool:
        with self._lock:
            items = self._read_locked()
            kept = [it for it in items if it.get("id") != item_id]
            if len(kept) == len(items):
                return False
            self._write_locked(kept)
            return True


recent_store = RecentStore()
