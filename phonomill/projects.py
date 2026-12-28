"""Project files: versioned JSON beside the media, written atomically.

A project links its transcript to one media file through the media name and
the content fingerprint computed by ``fingerprint``. The fingerprint layout
(size as a little-endian double, first and last megabyte, SHA-256, first 12
bytes hex) matches ``SessionStore.fingerprint`` in the Angular client, so the
same file always yields the same value whatever the source.
"""

import hashlib
import json
import os
import struct
import tempfile
from pathlib import Path

from .media import AUDIO, VIDEO

VERSION = 1
MAX_BYTES = 16 * 1024 * 1024
MB = 1 << 20


class ProjectError(Exception):
    """The project body is not a valid Phonomill project."""


class VersionError(ProjectError):
    """The project uses a schema version this build cannot read."""


def fingerprint(path: Path) -> str:
    size = path.stat().st_size
    with open(path, "rb") as handle:
        head = handle.read(MB)
        handle.seek(max(MB, size - MB))
        tail = handle.read(MB)
    blob = struct.pack("<d", size) + head + tail
    return hashlib.sha256(blob).digest()[:12].hex()


def data_dir() -> Path:
    """Per-user fallback folder for projects whose media folder is read-only."""
    if os.name == "nt":
        base = os.environ.get("LOCALAPPDATA") or os.path.expanduser("~")
        return Path(base) / "Phonomill" / "projects"
    base = os.environ.get("XDG_DATA_HOME") or Path.home() / ".local" / "share"
    return Path(base) / "phonomill" / "projects"


def validate(body) -> dict:
    if not isinstance(body, dict):
        raise ProjectError("A project must be a JSON object")
    if body.get("version") != VERSION:
        raise VersionError(f"Unsupported project version: {body.get('version')!r}")
    media = body.get("media")
    if not isinstance(media, dict) or not isinstance(media.get("name"), str) or not media["name"]:
        raise ProjectError("media.name must be a non-empty string")
    models = body.get("models", [])
    if not isinstance(models, list):
        raise ProjectError("models must be a list when present")
    for model in models:
        if not isinstance(model, dict) or not all(
            isinstance(model.get(key), str) and model.get(key)
            for key in ("id", "key", "repo", "revision")
        ):
            raise ProjectError("Each model needs id, key, repo and revision strings")
    words = body.get("words")
    if not isinstance(words, list):
        raise ProjectError("words must be a list")
    for word in words:
        if not isinstance(word, dict):
            raise ProjectError("Each word must be an object")
        if not isinstance(word.get("text"), str):
            raise ProjectError("Each word needs a text string")
        for key in ("start", "end"):
            value = word.get(key)
            if not isinstance(value, (int, float)) or isinstance(value, bool):
                raise ProjectError(f"Word {key} must be a number")
        speaker = word.get("speaker")
        if not isinstance(speaker, int) or isinstance(speaker, bool) or speaker < 0:
            raise ProjectError("Word speaker must be a non-negative integer")
        _model_ref(word, models, "Word")
    speakers = body.get("speakers")
    if not isinstance(speakers, list) or not all(isinstance(s, str) for s in speakers):
        raise ProjectError("speakers must be a list of strings")
    completed = body.get("completed")
    if not isinstance(completed, list):
        raise ProjectError("completed must be a list")
    for block in completed:
        if not isinstance(block, dict):
            raise ProjectError("Each completed block must be an object")
        for key in ("start", "end"):
            value = block.get(key)
            if not isinstance(value, (int, float)) or isinstance(value, bool):
                raise ProjectError(f"Completed block {key} must be a number")
        _model_ref(block, models, "Completed block")
    if not isinstance(body.get("complete"), bool):
        raise ProjectError("complete must be a boolean")
    saved_at = body.get("savedAt")
    if not isinstance(saved_at, int) or isinstance(saved_at, bool) or saved_at < 0:
        raise ProjectError("savedAt must be a non-negative integer")
    revision = body.get("revision")
    if not isinstance(revision, int) or isinstance(revision, bool) or revision < 0:
        raise ProjectError("revision must be a non-negative integer")
    duration = body.get("duration")
    if not isinstance(duration, (int, float)) or isinstance(duration, bool) or duration < 0:
        raise ProjectError("duration must be a non-negative number")
    if not isinstance(body.get("model"), str) or not isinstance(body.get("language"), str):
        raise ProjectError("model and language must be strings")
    cues = body.get("cues")
    if cues is not None:
        if not isinstance(cues, list):
            raise ProjectError("cues must be a list when present")
        for cue in cues:
            if not isinstance(cue, dict):
                raise ProjectError("Each cue must be an object")
            for key in ("start", "end"):
                value = cue.get(key)
                if not isinstance(value, (int, float)) or isinstance(value, bool):
                    raise ProjectError(f"Cue {key} must be a number")
            lines = cue.get("lines")
            if not isinstance(lines, list) or not all(isinstance(s, str) for s in lines):
                raise ProjectError("Cue lines must be a list of strings")
            for key in ("id", "from", "to", "speaker"):
                value = cue.get(key)
                if not isinstance(value, int) or isinstance(value, bool) or value < 0:
                    raise ProjectError(f"Cue {key} must be a non-negative integer")
    return body


def load(path: Path) -> dict:
    try:
        body = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise ProjectError(f"Cannot read the project: {exc}") from exc
    return validate(body)


def save(path: Path, doc: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=".phonomill-", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="") as handle:
            json.dump(doc, handle, ensure_ascii=False)
            handle.flush()
        os.replace(tmp, path)
    except OSError:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def _stored_fingerprint(path: Path) -> str | None:
    try:
        doc = load(path)
    except ProjectError:
        return None
    fp = doc.get("media", {}).get("fingerprint")
    return fp if isinstance(fp, str) else None


def project_path(media: Path) -> Path:
    """Where the project for this media lives, never stealing another file's project."""
    parent = media.parent
    beside = parent / f"{media.stem}.phonomill.json"
    full = parent / f"{media.name}.phonomill.json"
    stem_clash = any(
        other != media
        and other.suffix.lower() in AUDIO | VIDEO
        and other.stem == media.stem
        and other.is_file()
        for other in _siblings(parent)
    )
    fp = fingerprint(media)
    stored = _stored_fingerprint(beside) if beside.exists() else None
    # A stem project whose fingerprint matches this media belongs to it and
    # stays reachable; only a project owned by different media is stolen.
    stolen = stem_clash if stored is None else stored != fp
    target = full if stolen else beside
    if not os.access(parent, os.W_OK):
        return _fallback_path(media, target)
    return target


def _siblings(parent: Path):
    try:
        return list(parent.iterdir())
    except OSError:
        return []


def _fallback_path(media: Path, target: Path) -> Path:
    folder = data_dir()
    candidate = folder / target.name
    stored = _stored_fingerprint(candidate)
    fp = fingerprint(media)
    if candidate.exists() and stored not in (None, fp):
        digest = hashlib.sha1(str(media.parent).encode("utf-8")).hexdigest()[:8]
        candidate = folder / f"{media.stem}.{digest}.phonomill.json"
    return candidate


def _model_ref(item: dict, models: list, label: str):
    """An optional index into the project's models list."""
    if "model" not in item:
        return
    index = item["model"]
    if not isinstance(index, int) or isinstance(index, bool) or not 0 <= index < len(models):
        raise ProjectError(f"{label} model must index the models list")


def build(doc: dict, media: Path, revision: int) -> dict:
    """Fill the server-owned fields of a validated project body."""
    return {
        "version": VERSION,
        "media": {
            "name": doc["media"]["name"],
            "fingerprint": fingerprint(media),
            "size": media.stat().st_size,
        },
        "duration": doc["duration"],
        "model": doc["model"],
        "models": doc.get("models") or [],
        "language": doc["language"],
        "words": doc["words"],
        "speakers": doc["speakers"],
        "completed": doc["completed"],
        "complete": doc["complete"],
        "cues": doc.get("cues") or [],
        "savedAt": doc["savedAt"],
        "revision": revision,
    }
