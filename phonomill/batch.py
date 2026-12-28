"""Recoverable batch queue. One worker thread keeps jobs moving with the
window closed. State lives in batch.json in the per-user data directory,
written atomically; paths stay there and in memory, never in API bodies."""

import hashlib
import json
import os
import re
import subprocess
import tempfile
import threading
import time
import uuid
import wave
from contextlib import nullcontext
from pathlib import Path

from . import catalog, transcriptions
from .media import AUDIO, VIDEO
from .transcriptions import chunks

RATE = 16000
_PATHY = re.compile(r"[A-Za-z]:[\\/]\S*|/\S*/\S*")


def _note(exc) -> str:
    """First line of an error with absolute paths masked, safe to expose."""
    text = str(exc).splitlines()[0] if str(exc) else type(exc).__name__
    return _PATHY.sub("<path>", text)[:120]


def data_dir() -> Path:
    """Per-user folder for the queue state file."""
    override = os.environ.get("PHONOMILL_BATCH_DIR")
    if override:
        return Path(override)
    if os.name == "nt":
        base = os.environ.get("LOCALAPPDATA") or os.path.expanduser("~")
        return Path(base) / "Phonomill" / "batch"
    base = os.environ.get("XDG_DATA_HOME") or Path.home() / ".local" / "share"
    return Path(base) / "phonomill" / "batch"


def _atomic(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=".tmp-", suffix=".tmp")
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


def _sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


class Live:
    """Counter of active live sessions; the queue yields between blocks."""

    def __init__(self):
        self._count = 0
        self._lock = threading.Lock()

    def enter(self):
        with self._lock:
            self._count += 1

    def exit(self):
        with self._lock:
            if self._count:
                self._count -= 1

    @property
    def active(self):
        with self._lock:
            return self._count > 0


live = Live()


def _unspaced(text: str) -> bool:
    """True for CJK runs that must be joined without a space."""
    cjk = any("\u3040" <= char <= "\u30ff" or "\u3400" <= char <= "\u9fff" for char in text)
    return cjk and not any(char == " " for char in text.strip())


def wrap(text: str, limit: int = 42, lines: int = 2) -> list:
    """Wrap like wrapText in frontend/src/app/utils/subtitles.ts: pick the
    space nearest the middle of the remaining text, never past the limit."""
    if len(text) <= limit:
        return [text]
    out = []
    remaining = text
    while len(out) < lines - 1 and len(remaining) > limit:
        target = len(remaining) // 2
        best = -1
        balance = None
        for index, char in enumerate(remaining):
            if len(out) >= lines - 1:
                break
            if char in " \n":
                distance = abs(index - target)
                if index <= limit and (balance is None or distance < balance):
                    balance = distance
                    best = index
        if best < 0:
            out.append(remaining[:limit])
            remaining = remaining[limit:]
        else:
            out.append(remaining[:best].strip())
            remaining = remaining[best:].strip()
    if remaining:
        out.append(remaining)
    return out


def derive_cues(words: list) -> list:
    """Group timed words into cues with the derivedCues rules."""
    cues = []
    bucket = []
    count = 0

    def flush():
        nonlocal count
        if not bucket:
            return
        first, last = bucket[0], bucket[-1]
        texts = [words[i]["text"].strip() for i in bucket]
        joined = "".join(texts)
        sep = "" if _unspaced(joined) else " "
        text = sep.join(texts).strip()
        cues.append(
            {
                "id": len(cues),
                "start": words[first]["start"],
                "end": words[last]["end"],
                "lines": wrap(text),
                "from": first,
                "to": last,
                "speaker": words[first].get("speaker", 0),
            }
        )
        bucket.clear()
        count = 0

    for i, w in enumerate(words):
        text = w["text"].strip()
        if not text:
            continue
        if bucket:
            first = words[bucket[0]]
            prev = words[bucket[-1]]
            chars = count + 1 + len(text)
            if (
                w.get("speaker", 0) != first.get("speaker", 0)
                or chars > 80
                or w["end"] - first["start"] > 6
                or w["start"] - prev["end"] > 1.5
            ):
                flush()
        bucket.append(i)
        count = len(text) if len(bucket) == 1 else count + 1 + len(text)
        if text[-1:] in ".!?。！？" and w["end"] - words[bucket[0]]["start"] >= 1.2:
            flush()
    flush()
    return cues


def cues_to_srt(
    cues: list,
    speakers: list[str] | None = None,
    include_speakers: bool = False,
) -> str:
    blocks = []
    for n, cue in enumerate(cues, 1):
        start, end = cue["start"], cue["end"]
        lines = list(cue["lines"])
        if include_speakers and lines:
            spk_idx = int(cue.get("speaker", 0) or 0)
            name = (
                speakers[spk_idx]
                if speakers and 0 <= spk_idx < len(speakers)
                else f"Speaker {spk_idx + 1}"
            )
            lines[0] = f"{name}: {lines[0]}"
        blocks.append(
            f"{n}\n{transcriptions.timestamp(int(start * 1000))} --> "
            f"{transcriptions.timestamp(int(end * 1000))}\n" + "\n".join(lines) + "\n"
        )
    return "\n".join(blocks)


def _media_files(path):
    """One file or every media file under a folder, in name order."""
    root = Path(path)
    if root.is_dir():
        yield from sorted(
            (p for p in root.rglob("*") if p.is_file() and p.suffix.lower() in AUDIO | VIDEO),
            key=lambda p: p.name.lower(),
        )
    elif root.is_file() and root.suffix.lower() in AUDIO | VIDEO:
        yield root


def _folder_files(folder):
    """Supported media directly inside a folder, not recursive, in name order."""
    root = Path(folder)
    if not root.is_dir():
        return []
    return sorted(
        (p for p in root.iterdir() if p.is_file() and p.suffix.lower() in AUDIO | VIDEO),
        key=lambda p: p.name.lower(),
    )


def duration_of(media: Path):
    """Cheap duration in seconds from a WAV header or ffprobe, else None."""
    try:
        if media.suffix.lower() == ".wav":
            with wave.open(str(media), "rb") as handle:
                rate = handle.getframerate()
                return handle.getnframes() / rate if rate else None
        done = subprocess.run(
            [
                "ffprobe",
                "-v",
                "error",
                "-show_entries",
                "format=duration",
                "-of",
                "default=nk=1:nw=1",
                str(media),
            ],
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
            **({"creationflags": subprocess.CREATE_NO_WINDOW} if os.name == "nt" else {}),
        )
        value = done.stdout.strip()
        return float(value) if value else None
    except Exception:  # noqa: BLE001 - duration is best-effort metadata
        return None


class Queue:
    """Ordered jobs, one worker thread, atomic batch.json state."""

    def __init__(self, runtime=None, directory=None):
        self.runtime = runtime
        self.directory = Path(directory) if directory else None
        self._lock = threading.RLock()
        self._cond = threading.Condition(self._lock)
        self._plock = nullcontext()
        self._jobs = []
        self._srt_hashes = {}
        self._worker = None
        self._attached = False
        self._stop = threading.Event()

    def _base(self) -> Path:
        return self.directory or data_dir()

    def path(self) -> Path:
        return self._base() / "batch.json"

    def _load(self):
        path = self.path()
        try:
            body = json.loads(path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return []
        except (OSError, ValueError):
            # Corrupt state is preserved for inspection; the queue starts empty.
            try:
                os.replace(path, path.with_name("batch.json.bad"))
            except OSError:
                pass
            return []
        if not isinstance(body, dict):
            return []
        self._srt_hashes = body.get("srt_hashes", {}) or {}
        return body.get("jobs", [])

    def _save(self):
        with self._lock:
            path = self.path()
            path.parent.mkdir(parents=True, exist_ok=True)
            fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=".batch-", suffix=".tmp")
            try:
                with os.fdopen(fd, "w", encoding="utf-8", newline="") as handle:
                    json.dump(
                        {"jobs": self._jobs, "srt_hashes": self._srt_hashes},
                        handle,
                        ensure_ascii=False,
                    )
                    handle.flush()
                os.replace(tmp, path)
            except OSError:
                try:
                    os.unlink(tmp)
                except OSError:
                    pass
                raise

    def attach(self, runtime, lock=None, live_counter=None):
        if self._attached:
            return
        self._attached = True
        self.runtime = runtime
        if lock is not None:
            self._plock = lock
        if live_counter is not None:
            global live
            live = live_counter
        self._jobs = []
        for job in self._load():
            if job["status"] == "running":
                job["status"] = "waiting"
            self._jobs.append(job)
        self._save()
        self.start()

    def start(self):
        with self._lock:
            self._stop.clear()
            if self._worker is not None and self._worker.is_alive():
                self._cond.notify_all()
                return
            self._worker = threading.Thread(target=self._loop, daemon=True)
            self._worker.start()
            self._cond.notify_all()

    def stop(self, timeout=5.0):
        with self._cond:
            self._stop.set()
            self._cond.notify_all()
        worker = self._worker
        if worker is not None and worker.is_alive():
            worker.join(timeout)
        self._worker = None
        self._attached = False

    def _loop(self):
        while not self._stop.is_set():
            with self._cond:
                if self._stop.is_set():
                    return
                job = next((j for j in self._jobs if j["status"] == "waiting"), None)
                if job is None:
                    self._cond.wait()
                    continue
                job["status"] = "running"
                self._save()
            try:
                self._run(job)
            except Exception as exc:  # noqa: BLE001 - one job must not stop the queue
                self._terminal(job["id"], "failed", note=_note(exc))
                self._delete_checkpoint(job["id"])

    def _status(self, job_id):
        with self._cond:
            job = next((j for j in self._jobs if j["id"] == job_id), None)
            return job["status"] if job else None

    def _terminal(self, job_id, status, note="", skip=False):
        """Compare-and-set a terminal status; never overwrite a live change."""
        with self._cond:
            job = next((j for j in self._jobs if j["id"] == job_id), None)
            if job is None or job["status"] != "running":
                return False
            job["status"] = status
            if note:
                job["note"] = note
            if skip:
                job["skip"] = True
            self._save()
            return True

    def _progress(self, job, done, seconds):
        with self._cond:
            job["done"] = done
            job["seconds"] = seconds
            self._save()

    def _options(self, job):
        """Engine options of the job: fixed on its first run so that a restart
        resumes with the same model; None when no speech model is installed."""
        existing = job.get("options") if isinstance(job.get("options"), dict) else {}
        if not existing or not existing.get("model"):
            selected = getattr(self.runtime, "selected", None)
            if not selected:
                have = catalog.inventory()
                installed = (
                    key
                    for key in ("q4", "large-q4")
                    if have[key]["size"] and have[key]["have"] == have[key]["size"]
                )
                key = next(installed, None)
                if key is None:
                    return None
                selected = {"model": key}
            merged = dict(selected)
            merged.update(existing)
            job["options"] = merged
        opts = dict(job["options"])
        opts.setdefault("language", None)
        opts.setdefault("mode", "verbatim")
        opts.setdefault("timestamps", True)
        return opts

    def _left(self, job):
        """True when the job was paused, cancelled, removed or requeued meanwhile."""
        return self._stop.is_set() or self._status(job["id"]) != "running"

    def _leave(self, job, words, blocks, meta):
        with self._cond:
            if self._status(job["id"]) in ("running", "paused", "waiting"):
                self._save_checkpoint(job, words, blocks, meta)

    def _checkpoint_path(self, job_id) -> Path:
        return self._base() / f"{job_id}.json"

    def _save_checkpoint(self, job, words, blocks, meta):
        doc = {"words": words, "blocks": blocks, **meta}
        _atomic(self._checkpoint_path(job["id"]), json.dumps(doc, ensure_ascii=False))

    def _load_checkpoint(self, job, meta):
        try:
            doc = json.loads(self._checkpoint_path(job["id"]).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None
        if any(doc.get(key) != value for key, value in meta.items()):
            return None
        return doc.get("words", []), doc.get("blocks", [])

    def _delete_checkpoint(self, job_id):
        try:
            self._checkpoint_path(job_id).unlink()
        except OSError:
            pass

    def _output_paths(self, media: Path, job: dict | None = None):
        """Return (project_path, srt_path) for a job. Both sit beside the media
        file by default."""
        from . import projects

        out_dir = (job or {}).get("output_dir")
        if out_dir:
            base = Path(out_dir)
            return base / (media.stem + ".phonomill.json"), base / (media.stem + ".srt")
        return projects.project_path(media), media.with_name(media.stem + ".srt")

    def _outputs_present(self, media: Path, job: dict | None = None) -> bool:
        """True when usable output already exists for the job."""
        from . import projects

        formats = set((job or {}).get("formats") or ("srt", "project"))
        path, srt = self._output_paths(media, job)
        if "project" in formats and path.is_file():
            try:
                doc = projects.load(path)
            except projects.ProjectError:
                return True  # unreadable or newer schema: not ours to overwrite
            if doc.get("complete") or doc.get("words"):
                return True
        if "srt" in formats:
            return srt.is_file() and self._srt_hashes.get(str(srt)) != _sha256(srt)
        return False

    def _run(self, job):
        from . import projects

        media = Path(job["path"])
        opts = self._options(job)
        if opts is None:
            self._terminal(job["id"], "failed", note="No speech model is installed.")
            return
        stat = _media_stat(media)
        fingerprint = projects.fingerprint(media)
        meta = {
            "size": stat[0],
            "mtime_ns": stat[1],
            "fingerprint": fingerprint,
            "model": opts["model"],
            "identity": catalog.IDENTITY.get(opts["model"], {}).get("id"),
            "language": "auto",
        }
        if not job.get("force") and self._outputs_present(media, job):
            self._terminal(job["id"], "done", note="output skipped", skip=True)
            self._delete_checkpoint(job["id"])
            return
        words, blocks = [], []
        checkpoint = self._load_checkpoint(job, meta)
        if checkpoint:
            words, blocks = checkpoint
        done = round(blocks[-1]["end"] * RATE) if blocks else 0
        self._progress(job, len(blocks), blocks[-1]["end"] if blocks else 0)
        try:
            with media.open("rb") as handle:
                for offset, audio in chunks(handle):
                    if offset < done:
                        continue
                    while live.active and not self._left(job):
                        time.sleep(0.1)
                    if self._left(job):
                        self._leave(job, words, blocks, meta)
                        return
                    if _media_stat(media) != stat:
                        raise RuntimeError("The file changed")
                    result = self.runtime.run(opts, audio)
                    if self._left(job):
                        self._leave(job, words, blocks, meta)
                        return
                    for word in result.get("words", []):
                        words.append(
                            {
                                "text": word["text"],
                                "start": word["start"] + offset / RATE,
                                "end": word["end"] + offset / RATE,
                                "speaker": word.get("speaker", 0),
                                "model": 0,
                            }
                        )
                    blocks.append(
                        {"start": offset / RATE, "end": (offset + len(audio)) / RATE, "model": 0}
                    )
                    done = offset + len(audio)
                    self._progress(job, len(blocks), blocks[-1]["end"])
                    self._save_checkpoint(job, words, blocks, meta)
        except Exception as exc:  # noqa: BLE001 - queue must survive job failures
            if self._left(job):
                self._leave(job, words, blocks, meta)
                return
            self._terminal(job["id"], "failed", note=_note(exc))
            self._delete_checkpoint(job["id"])
            return
        self._finish(projects, media, job, words, blocks, meta)

    def _finish(self, projects, media, job, words, blocks, meta):
        if self._left(job):
            self._leave(job, words, blocks, meta)
            return
        force = job.get("force")
        formats = set(job.get("formats") or ("srt", "project"))
        path, srt = self._output_paths(media, job)
        with self._plock:
            skip = not force and self._outputs_present(media, job)
            if not skip:
                existing = None
                if "project" in formats and path.is_file():
                    try:
                        existing = projects.load(path)
                    except projects.ProjectError:
                        existing = None
                doc = projects.build(
                    {
                        "media": {"name": media.name},
                        "duration": blocks[-1]["end"] if blocks else 0,
                        "model": meta["model"],
                        "models": [catalog.IDENTITY[meta["model"]]]
                        if meta["model"] in catalog.IDENTITY
                        else [],
                        "language": meta["language"],
                        "words": words,
                        "speakers": ["Speaker 1"],
                        "completed": blocks,
                        "complete": True,
                        "cues": derive_cues(words),
                        "savedAt": int(time.time() * 1000),
                    },
                    media,
                    (existing or {}).get("revision", 0) + 1,
                )
                if "srt" in formats:
                    self._write_srt(media, doc, srt_path=srt)
                if "project" in formats:
                    path.parent.mkdir(parents=True, exist_ok=True)
                    projects.save(path, doc)
        if skip:
            self._terminal(job["id"], "done", note="output skipped", skip=True)
        else:
            self._terminal(job["id"], "done")
        self._delete_checkpoint(job["id"])

    def _write_srt(self, media: Path, doc: dict, srt_path: Path | None = None):
        srt = srt_path or media.with_name(media.stem + ".srt")
        _atomic(srt, cues_to_srt(doc.get("cues", [])))
        self._srt_hashes[str(srt)] = _sha256(srt)

    def add(self, paths, *, options=None):
        formats = None
        if isinstance(options, dict) and options.get("exportSrt") is False:
            formats = ("project",)
        return self.add_with_policy(paths, formats=formats, options=options)

    def add_with_policy(self, paths, *, formats=None, output_dir=None, options=None):
        jobs = self._new_jobs(paths)
        for job in jobs:
            if formats:
                job["formats"] = list(formats)
            if output_dir:
                job["output_dir"] = str(output_dir)
            if options:
                job["options"] = dict(options)
        with self._cond:
            self._jobs += jobs
            self._save()
        self.start()
        return [{"id": job["id"], "name": job["name"]} for job in jobs]

    def add_folder(self, folder, *, options=None):
        return self.add(_folder_files(folder), options=options)

    def _new_jobs(self, paths):
        jobs = []
        for path in paths:
            for media in _media_files(path):
                try:
                    size = media.stat().st_size
                except OSError:
                    continue
                job = {
                    "id": uuid.uuid4().hex,
                    "name": media.name,
                    "path": str(media),
                    "size": size,
                    "duration": duration_of(media),
                    "status": "waiting",
                    "done": 0,
                    "seconds": 0,
                    "note": "",
                }
                jobs.append(job)
        return jobs

    def list(self):
        with self._lock:
            return [
                {
                    "id": j["id"],
                    "name": j["name"],
                    "status": j["status"],
                    "size": j["size"],
                    "duration": j.get("duration"),
                    "done": j["done"],
                    "seconds": j["seconds"],
                    "note": j["note"],
                    "skip": j.get("skip", False),
                }
                for j in self._jobs
            ]

    def reorder(self, order):
        with self._cond:
            by_id = {j["id"]: j for j in self._jobs}
            listed, seen = [], set()
            for job_id in order:
                if job_id in by_id and job_id not in seen:
                    listed.append(by_id[job_id])
                    seen.add(job_id)
            missing = [j for j in self._jobs if j["id"] not in seen]
            self._jobs = listed + missing
            self._save()
            self._cond.notify_all()

    def job(self, job_id):
        with self._lock:
            return next((j for j in self._jobs if j["id"] == job_id), None)

    def pause(self, job_id):
        with self._cond:
            job = self.job(job_id)
            if job and job["status"] in ("running", "waiting"):
                job["status"] = "paused"
                self._save()
            self._cond.notify_all()

    def resume(self, job_id):
        with self._cond:
            job = self.job(job_id)
            if job and job["status"] == "paused":
                job["status"] = "waiting"
                self._save()
            self._cond.notify_all()

    def cancel(self, job_id):
        with self._cond:
            job = self.job(job_id)
            if job and job["status"] in ("running", "waiting", "paused"):
                job["status"] = "cancelled"
                job["note"] = ""
                self._save()
            self._delete_checkpoint(job_id)
            self._cond.notify_all()

    def retry(self, job_id):
        with self._cond:
            job = self.job(job_id)
            if job and job["status"] in ("failed", "cancelled"):
                job["status"] = "waiting"
                job["note"] = ""
                job["done"] = 0
                job["skip"] = False
                job.pop("force", None)
                job.pop("options", None)
                self._save()
            self._cond.notify_all()

    def remove(self, job_id):
        with self._cond:
            job = next((j for j in self._jobs if j["id"] == job_id), None)
            if job is not None:
                if job["status"] != "done":
                    job["status"] = "removed"
                self._jobs = [j for j in self._jobs if j["id"] != job_id]
                self._save()
            self._delete_checkpoint(job_id)
            self._cond.notify_all()

    def clear_finished(self) -> int:
        with self._cond:
            finished_ids = [
                j["id"] for j in self._jobs if j["status"] in ("done", "failed", "cancelled")
            ]
            if not finished_ids:
                return 0
            finished_set = set(finished_ids)
            self._jobs = [j for j in self._jobs if j["id"] not in finished_set]
            self._save()
            for job_id in finished_ids:
                self._delete_checkpoint(job_id)
            self._cond.notify_all()
            return len(finished_ids)

    def replace(self, job_id):
        with self._cond:
            job = self.job(job_id)
            if job and job["status"] == "done":
                job["status"] = "waiting"
                job["force"] = True
                job.pop("options", None)
                job["skip"] = False
                job["note"] = ""
                job["done"] = 0
                self._save()
            self._cond.notify_all()

    def open(self, job_id):
        from .media import refs

        job = self.job(job_id)
        if not job or job["status"] != "done":
            return None
        try:
            return refs.register(job["path"])
        except (KeyError, ValueError):
            return None


def _media_stat(media: Path):
    info = media.stat()
    return info.st_size, info.st_mtime_ns


queue = Queue()
