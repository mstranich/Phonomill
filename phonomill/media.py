"""Opaque, in-memory references to local media files.

The browser never sees filesystem paths: it only receives an unguessable ref
that the server maps back to a path. References are revoked when the desktop
window closes or when the caller releases one.
"""

import secrets
import threading
from pathlib import Path

AUDIO = {".wav", ".mp3", ".flac", ".ogg", ".oga", ".opus", ".m4a", ".aac"}
VIDEO = {".mp4", ".webm", ".mkv", ".mov", ".m4v"}


class Expired(Exception):
    """The referenced media disappeared or changed since it was registered."""


class MediaRefs:
    def __init__(self):
        self._lock = threading.Lock()
        self._items = {}

    def register(self, path):
        path = Path(path).resolve()
        if not path.is_file():
            raise ValueError("Not a regular media file")
        suffix = path.suffix.lower()
        video = suffix in VIDEO
        if suffix not in AUDIO and not video:
            raise ValueError("Unsupported media extension")
        info = path.stat()
        ref = secrets.token_urlsafe(32)
        with self._lock:
            self._items[ref] = (path, info.st_size, info.st_mtime_ns)
        return {
            "ref": ref,
            "name": path.name,
            "size": info.st_size,
            "video": video,
            "url": f"/api/media/{ref}",
        }

    def resolve(self, ref):
        with self._lock:
            item = self._items.get(ref)
        if item is None:
            raise KeyError(ref)
        path, size, mtime_ns = item
        try:
            info = path.stat()
        except OSError:
            raise Expired(ref)
        if info.st_size != size or info.st_mtime_ns != mtime_ns:
            raise Expired(ref)
        return path

    def revoke(self, ref):
        with self._lock:
            self._items.pop(ref, None)

    def clear(self):
        with self._lock:
            self._items.clear()


refs = MediaRefs()
