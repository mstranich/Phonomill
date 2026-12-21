"""Local inventory. Only install() may access the network."""

import gzip
import hashlib
import json
import shutil
import threading
from pathlib import Path

import httpx

ROOT = Path(__file__).resolve().parent.parent
MODELS = ROOT / "models"
REGISTRY = json.loads((ROOT / "assets/translations.json").read_text())
FILES = {}
IDENTITY = {}
LOCK = threading.Lock()
SPEECH = ("q4", "large-q4")
for key in SPEECH:
    spec = json.loads(Path(__file__).with_name(key + ".json").read_text())
    repo, revision = spec["url"].split("huggingface.co/", 1)[1].split("/resolve/")
    hashes = "".join(f"{name}:{info['sha256']}\n" for name, info in sorted(spec["files"].items()))
    IDENTITY[key] = {
        "id": hashlib.sha256(f"{repo}@{revision.strip('/')}\n{hashes}".encode()).hexdigest()[:16],
        "key": key,
        "repo": repo,
        "revision": revision.strip("/"),
    }
    FILES[key] = {
        name: dict(info, url=spec["url"] + name)
        for name, info in spec["files"].items()
        if ".onnx" in name
    }
FILES["voice"] = {
    "voice.onnx": {
        "size": 26530309,
        "sha256": "7bb2f06e9df17cdf1ef14ee8a15ab08ed28e8d0ef5054ee135741560df2ec068",
        "url": "https://huggingface.co/Wespeaker/wespeaker-voxceleb-resnet34-LM/resolve/main/voxceleb_resnet34_LM.onnx",
    }
}
FILES["rt"] = {
    "runtime.wasm": {
        "size": 5174294,
        "sha256": "95a2b58dd6773bf1b3f345d71f9149928b9f75f4ec9c9064c0b3e42c298671b2",
        "url": "https://cdn.jsdelivr.net/npm/@browsermt/bergamot-translator@0.4.9/worker/bergamot-translator-worker.wasm",
    }
}
TRANSLATIONS = {}
for key, entries in REGISTRY["models"].items():
    options = [e for e in entries if isinstance(e, dict)]
    if options:
        entry = next((e for e in options if e["releaseStatus"].startswith("Release")), options[0])
        TRANSLATIONS[key] = entry["files"]
        FILES[key] = {
            f["path"]: dict(f, url=REGISTRY["baseUrl"] + "/" + f["path"])
            for f in entry["files"].values()
        }


def inventory():
    out = {}
    for key, files in FILES.items():
        sizes = {name: f["size"] for name, f in files.items()}
        have = sum(size for name, size in sizes.items() if valid(MODELS / key / name, size))
        out[key] = {
            "size": sum(sizes.values()),
            "have": have,
            "files": {n: {"size": s} for n, s in sizes.items()},
            **({"identity": IDENTITY[key]} if key in IDENTITY else {}),
        }
    return out


def valid(path, size):
    try:
        return path.stat().st_size == size
    except FileNotFoundError:
        return False


def install(key, progress=lambda *_: None):
    files = FILES[key]
    with LOCK:
        total = sum(f["size"] for f in files.values())
        done = 0
        for name, info in files.items():
            dest = MODELS / key / name
            if not valid(dest, info["size"]):
                dest.parent.mkdir(exist_ok=True, parents=True)
                tmp = dest.with_suffix(dest.suffix + ".partial")
                repo, rev, _ = info["url"].rsplit("/", 2)
                cache = (
                    Path.home()
                    / ".cache/huggingface/hub"
                    / ("models--" + repo.split(".co/")[-1].removesuffix("/resolve").replace("/", "--"))
                    / "snapshots"
                    / rev
                    / name
                )
                if key in SPEECH and cache.is_file():
                    shutil.copyfile(cache, tmp)
                else:
                    with httpx.stream("GET", info["url"], follow_redirects=True, timeout=120) as r:
                        r.raise_for_status()
                        with tmp.open("wb") as fp:
                            for chunk in r.iter_bytes(1024 * 1024):
                                fp.write(chunk)
                                if fp.tell() < info["size"]:
                                    progress(done + fp.tell(), total)
                if not valid(tmp, info["size"]):
                    raise ValueError(f"Wrong size for {name} ({tmp.stat().st_size})")
                if "sha256" in info:
                    with tmp.open("rb") as fp:
                        if hashlib.file_digest(fp, "sha256").hexdigest() != info["sha256"]:
                            raise ValueError(f"Invalid SHA-256 for {name}")
                if "uncompressedHash" in info:
                    with gzip.open(tmp, "rb") as fp:
                        if hashlib.file_digest(fp, "sha256").hexdigest() != info["uncompressedHash"]:
                            raise ValueError(f"Invalid uncompressed SHA-256 for {name}")
                tmp.replace(dest)
            done += info["size"]
            progress(done, total)


def remove(key):
    with LOCK:
        for name in FILES[key]:
            (MODELS / key / name).unlink(missing_ok=True)
