"""Automated watched folders.

Watches user-configured local folders and enqueues stable, locally available
media files into the recoverable Batch queue. State lives in ``watch.json`` in
the per-user data directory, written atomically. No environment variables are
used for configuration.
"""

from __future__ import annotations

import hashlib
import json
import os
import tempfile
import threading
import time
import uuid
from pathlib import Path
from typing import Callable

from .media import AUDIO, VIDEO

ALL_MEDIA = frozenset(AUDIO | VIDEO)

# Windows file attribute flags for cloud-only / dehydrated placeholders.
FILE_ATTRIBUTE_OFFLINE = 0x1000
FILE_ATTRIBUTE_RECALL_ON_OPEN = 0x40000
FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS = 0x400000
_CLOUD_ATTR_MASK = (
    FILE_ATTRIBUTE_OFFLINE | FILE_ATTRIBUTE_RECALL_ON_OPEN | FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS
)

DEFAULT_POLL_INTERVAL = 1.5
DEFAULT_STABLE_CHECKS = 2


def data_dir() -> Path:
    """Per-user folder for the watch rules and seen-file state."""
    if os.name == "nt":
        base = os.environ.get("LOCALAPPDATA") or os.path.expanduser("~")
        return Path(base) / "Phonomill" / "watch"
    base = os.environ.get("XDG_DATA_HOME") or Path.home() / ".local" / "share"
    return Path(base) / "phonomill" / "watch"


def _atomic(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=".watch-", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="") as handle:
            handle.write(text)
            handle.flush()
        os.replace(tmp, path)
    except OSError:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def is_cloud_only(path: Path) -> bool:
    """Return True when the file is a cloud-only / offline placeholder."""
    try:
        info = path.stat()
    except OSError:
        return False
    attrs = getattr(info, "st_file_attributes", 0) or 0
    return bool(attrs & _CLOUD_ATTR_MASK)


def _hydrate_file(path: Path) -> None:
    """Trigger cloud-storage recall (e.g. OneDrive Files On-Demand) by reading
    a single byte. Errors are ignored so the watcher retries on future scans."""
    try:
        with path.open("rb") as handle:
            handle.read(1)
    except OSError:
        pass


def _file_identity(info: os.stat_result) -> str | None:
    dev = getattr(info, "st_dev", 0)
    ino = getattr(info, "st_ino", 0)
    if dev and ino:
        return f"{dev}:{ino}"
    return None


def _fingerprint(path: Path, size: int) -> str | None:
    """Fast partial content fingerprint (first/last 64 KiB + size)."""
    try:
        hasher = hashlib.sha256()
        hasher.update(str(size).encode("ascii"))
        with path.open("rb") as handle:
            head = handle.read(65536)
            hasher.update(head)
            if size > 131072:
                handle.seek(size - 65536)
                hasher.update(handle.read(65536))
            elif size > 65536:
                hasher.update(handle.read(65536))
        return hasher.hexdigest()
    except OSError:
        return None


def _normalize_extensions(extensions) -> list[str] | str:
    if not extensions or extensions == "all":
        return "all"
    cleaned = []
    for ext in extensions:
        item = str(ext).strip().lower()
        if not item:
            continue
        if not item.startswith("."):
            item = "." + item
        if item in ALL_MEDIA and item not in cleaned:
            cleaned.append(item)
    return cleaned if cleaned else "all"


def _normalize_formats(formats) -> list[str]:
    allowed = ("srt", "project")
    if not formats:
        return ["srt", "project"]
    out = [f for f in allowed if f in formats]
    return out if out else ["srt", "project"]


def _matches_extension(path: Path, extensions) -> bool:
    ext = path.suffix.lower()
    if ext not in ALL_MEDIA:
        return False
    if extensions == "all":
        return True
    return ext in extensions


def _iter_media(root: Path, extensions, recursive: bool):
    if not root.is_dir():
        return
    if recursive:
        for dirpath, _dirnames, filenames in os.walk(root):
            base = Path(dirpath)
            for name in sorted(filenames, key=str.lower):
                candidate = base / name
                if _matches_extension(candidate, extensions):
                    yield candidate
    else:
        for entry in sorted(root.iterdir(), key=lambda p: p.name.lower()):
            if entry.is_file() and _matches_extension(entry, extensions):
                yield entry


class Watcher:
    """Background folder monitor feeding stable media into a Batch Queue."""

    def __init__(
        self,
        queue=None,
        directory: Path | None = None,
        poll_interval: float = DEFAULT_POLL_INTERVAL,
        stable_checks: int = DEFAULT_STABLE_CHECKS,
        cloud_check: Callable[[Path], bool] | None = None,
        hydrate_fn: Callable[[Path], None] | None = None,
    ):
        self._queue = queue
        self._directory = Path(directory) if directory else None
        self._poll_interval = max(0.05, float(poll_interval))
        self._stable_checks = max(1, int(stable_checks))
        self._cloud_check = cloud_check or is_cloud_only
        self._hydrate_fn = hydrate_fn or _hydrate_file
        self._lock = threading.RLock()
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self._rules: list[dict] = []
        # Persisted per-rule seen records: {rule_id: {"paths": [...], "identities": [...], "fingerprints": [...]}}
        self._seen: dict[str, dict[str, list[str]]] = {}
        # Volatile pending stability trackers: {rule_id: {path_str: (size, mtime_ns, count)}}
        self._pending: dict[str, dict[str, tuple[int, int, int]]] = {}
        # Volatile live status per rule: {rule_id: {"status": str, "syncing_count": int, "error": str | None}}
        self._runtime: dict[str, dict] = {}
        # Volatile set of cloud-only paths with an active hydration request.
        self._hydrating: set[str] = set()
        self._loaded = False

    def _base(self) -> Path:
        return self._directory or data_dir()

    def path(self) -> Path:
        return self._base() / "watch.json"

    def _ensure_loaded(self) -> None:
        if not self._loaded:
            self._load()

    def _load(self) -> None:
        with self._lock:
            self._loaded = True
            file_path = self.path()
            try:
                body = json.loads(file_path.read_text(encoding="utf-8"))
            except FileNotFoundError:
                self._rules = []
                self._seen = {}
                return
            except (OSError, ValueError):
                try:
                    os.replace(file_path, file_path.with_name("watch.json.bad"))
                except OSError:
                    pass
                self._rules = []
                self._seen = {}
                return
            if not isinstance(body, dict):
                self._rules = []
                self._seen = {}
                return
            self._rules = list(body.get("rules", []))
            raw_seen = body.get("seen", {}) or {}
            self._seen = {}
            for rule_id, rec in raw_seen.items():
                if isinstance(rec, dict):
                    self._seen[rule_id] = {
                        "paths": list(rec.get("paths", [])),
                        "identities": list(rec.get("identities", [])),
                        "fingerprints": list(rec.get("fingerprints", [])),
                    }

    def _save(self) -> None:
        with self._lock:
            payload = {"rules": self._rules, "seen": self._seen}
            _atomic(self.path(), json.dumps(payload, ensure_ascii=False, indent=2))

    def _seen_bucket(self, rule_id: str) -> dict[str, list[str]]:
        bucket = self._seen.get(rule_id)
        if bucket is None:
            bucket = {"paths": [], "identities": [], "fingerprints": []}
            self._seen[rule_id] = bucket
        return bucket

    def _record_seen(
        self,
        rule_id: str,
        path_str: str,
        identity: str | None = None,
        fp: str | None = None,
    ) -> None:
        bucket = self._seen_bucket(rule_id)
        if path_str not in bucket["paths"]:
            bucket["paths"].append(path_str)
        if identity and identity not in bucket["identities"]:
            bucket["identities"].append(identity)
        if fp and fp not in bucket["fingerprints"]:
            bucket["fingerprints"].append(fp)

    def _is_seen(
        self,
        rule_id: str,
        path_str: str,
        identity: str | None = None,
        fp: str | None = None,
    ) -> bool:
        bucket = self._seen.get(rule_id)
        if not bucket:
            return False
        if path_str in bucket["paths"]:
            return True
        if identity and identity in bucket["identities"]:
            return True
        if fp and fp in bucket["fingerprints"]:
            return True
        return False

    def _snapshot_existing(self, rule: dict) -> None:
        root = Path(rule["path"])
        if not root.is_dir():
            return
        for media in _iter_media(root, rule["extensions"], bool(rule["recursive"])):
            try:
                info = media.stat()
            except OSError:
                continue
            ident = _file_identity(info)
            fp = None if self._cloud_check(media) else _fingerprint(media, info.st_size)
            self._record_seen(rule["id"], str(media), ident, fp)

    def _rule_view(self, rule: dict) -> dict:
        rt = self._runtime.get(rule["id"])
        if not rule.get("enabled", True):
            status = "paused"
            syncing = 0
            error = None
        elif rt is not None:
            status = rt["status"]
            syncing = rt["syncing_count"]
            error = rt["error"]
        else:
            exists = Path(rule["path"]).is_dir()
            status = "watching" if exists else "disconnected"
            syncing = 0
            error = None if exists else "The drive is not connected. Watching continues when it returns."
        return {
            **rule,
            "status": status,
            "syncing_count": syncing,
            "error": error,
        }

    def list(self) -> list[dict]:
        with self._lock:
            self._ensure_loaded()
            return [self._rule_view(rule) for rule in self._rules]

    def create(self, payload: dict) -> dict:
        raw_path = str(payload.get("path", "")).strip()
        if not raw_path:
            raise ValueError("Folder path is required")
        folder = Path(raw_path)
        rule = {
            "id": uuid.uuid4().hex,
            "path": str(folder),
            "enabled": bool(payload.get("enabled", True)),
            "extensions": _normalize_extensions(payload.get("extensions", "all")),
            "recursive": bool(payload.get("recursive", False)),
            "profile": dict(payload.get("profile") or {}),
            "formats": _normalize_formats(payload.get("formats")),
            "output_mode": "folder" if payload.get("output_mode") == "folder" else "beside",
            "output_dir": str(payload["output_dir"]).strip()
            if payload.get("output_mode") == "folder" and payload.get("output_dir")
            else None,
            "include_existing": bool(payload.get("include_existing", False)),
            "hydrate_cloud": bool(payload.get("hydrate_cloud", False)),
        }
        with self._lock:
            self._ensure_loaded()
            self._rules.append(rule)
            if not rule["include_existing"]:
                self._snapshot_existing(rule)
            self._save()
            return self._rule_view(rule)

    def update(self, rule_id: str, payload: dict) -> dict | None:
        with self._lock:
            self._ensure_loaded()
            rule = next((r for r in self._rules if r["id"] == rule_id), None)
            if rule is None:
                return None
            if "enabled" in payload:
                rule["enabled"] = bool(payload["enabled"])
            if "extensions" in payload:
                rule["extensions"] = _normalize_extensions(payload["extensions"])
            if "recursive" in payload:
                rule["recursive"] = bool(payload["recursive"])
            if "profile" in payload and isinstance(payload["profile"], dict):
                rule["profile"] = dict(payload["profile"])
            if "formats" in payload:
                rule["formats"] = _normalize_formats(payload["formats"])
            if "output_mode" in payload:
                rule["output_mode"] = "folder" if payload["output_mode"] == "folder" else "beside"
            if rule["output_mode"] == "folder" and "output_dir" in payload:
                val = str(payload.get("output_dir") or "").strip()
                rule["output_dir"] = val or None
            elif rule["output_mode"] == "beside":
                rule["output_dir"] = None
            if "include_existing" in payload:
                rule["include_existing"] = bool(payload["include_existing"])
            if "hydrate_cloud" in payload:
                rule["hydrate_cloud"] = bool(payload["hydrate_cloud"])
            self._save()
            return self._rule_view(rule)

    def delete(self, rule_id: str) -> bool:
        with self._lock:
            self._ensure_loaded()
            before = len(self._rules)
            self._rules = [r for r in self._rules if r["id"] != rule_id]
            if len(self._rules) == before:
                return False
            self._seen.pop(rule_id, None)
            self._pending.pop(rule_id, None)
            self._runtime.pop(rule_id, None)
            self._save()
            return True

    def _start_hydration(self, media: Path, path_str: str) -> None:
        with self._lock:
            if path_str in self._hydrating:
                return
            self._hydrating.add(path_str)

        def _worker() -> None:
            try:
                self._hydrate_fn(media)
            finally:
                with self._lock:
                    self._hydrating.discard(path_str)

        threading.Thread(target=_worker, daemon=True).start()

    def attach(self, queue) -> None:
        with self._lock:
            self._queue = queue
            self._ensure_loaded()
            self._stop.clear()
            if self._thread is not None and self._thread.is_alive():
                return
            self._thread = threading.Thread(target=self._loop, daemon=True)
            self._thread.start()

    def stop(self, timeout: float = 5.0) -> None:
        self._stop.set()
        thread = self._thread
        if thread is not None and thread.is_alive():
            thread.join(timeout)
        self._thread = None

    def _loop(self) -> None:
        while not self._stop.is_set():
            try:
                self.scan_once()
            except Exception:  # noqa: BLE001 - watcher loop must stay alive
                pass
            self._stop.wait(self._poll_interval)

    def scan_once(self) -> list[dict]:
        """Run one poll cycle across all enabled rules. Returns enqueued jobs."""
        enqueued: list[dict] = []
        with self._lock:
            self._ensure_loaded()
            rules = [dict(r) for r in self._rules]

        for rule in rules:
            rule_id = rule["id"]
            if not rule.get("enabled", True):
                with self._lock:
                    self._runtime[rule_id] = {
                        "status": "paused",
                        "syncing_count": 0,
                        "error": None,
                    }
                continue

            root = Path(rule["path"])
            if not root.is_dir():
                with self._lock:
                    self._runtime[rule_id] = {
                        "status": "disconnected",
                        "syncing_count": 0,
                        "error": "The drive is not connected. Watching continues when it returns.",
                    }
                continue

            syncing = 0
            dirty = False
            pending = self._pending.setdefault(rule_id, {})
            present_paths: set[str] = set()

            try:
                candidates = list(_iter_media(root, rule["extensions"], bool(rule["recursive"])))
            except OSError:
                with self._lock:
                    self._runtime[rule_id] = {
                        "status": "disconnected",
                        "syncing_count": 0,
                        "error": "The drive is not connected. Watching continues when it returns.",
                    }
                continue

            for media in candidates:
                path_str = str(media)
                present_paths.add(path_str)
                try:
                    info = media.stat()
                except OSError:
                    continue

                ident = _file_identity(info)
                with self._lock:
                    if self._is_seen(rule_id, path_str, ident):
                        pending.pop(path_str, None)
                        continue

                if self._cloud_check(media):
                    syncing += 1
                    pending.pop(path_str, None)
                    if rule.get("hydrate_cloud"):
                        self._start_hydration(media, path_str)
                    continue

                size, mtime_ns = info.st_size, info.st_mtime_ns
                if size <= 0:
                    syncing += 1
                    pending[path_str] = (size, mtime_ns, 0)
                    continue

                prev = pending.get(path_str)
                if prev is not None and prev[0] == size and prev[1] == mtime_ns:
                    count = prev[2] + 1
                else:
                    count = 1
                pending[path_str] = (size, mtime_ns, count)

                if count < self._stable_checks:
                    syncing += 1
                    continue

                fp = _fingerprint(media, size)
                with self._lock:
                    if self._is_seen(rule_id, path_str, ident, fp):
                        self._record_seen(rule_id, path_str, ident, fp)
                        pending.pop(path_str, None)
                        dirty = True
                        continue

                # Enqueue into Batch with the rule's policy.
                if self._queue is not None:
                    out_dir = rule["output_dir"] if rule.get("output_mode") == "folder" else None
                    profile = rule.get("profile") or None
                    added = self._queue.add_with_policy(
                        [media],
                        formats=rule.get("formats"),
                        output_dir=out_dir,
                        options=profile,
                    )
                    enqueued.extend(added)

                with self._lock:
                    self._record_seen(rule_id, path_str, ident, fp)
                    pending.pop(path_str, None)
                    dirty = True

            # Drop stability trackers for files that vanished.
            for gone in [p for p in list(pending) if p not in present_paths]:
                pending.pop(gone, None)

            with self._lock:
                if dirty:
                    self._save()
                self._runtime[rule_id] = {
                    "status": "watching",
                    "syncing_count": syncing,
                    "error": None,
                }

        return enqueued


watcher = Watcher()
