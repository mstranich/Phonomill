"""Local inventory. Only install() may access the network."""

import gzip
import hashlib
import json
import os
import shutil
import sys
import threading
from pathlib import Path

import httpx


def is_frozen() -> bool:
    """True when running from a packaged/frozen executable (e.g. PyInstaller)."""
    return bool(getattr(sys, "frozen", False))


def cuda_libraries_available() -> bool:
    """Check whether ONNX Runtime CUDA provider and NVIDIA CUDA DLLs are present."""
    if os.name != "nt":
        return True
    capi = (
        assets_root() / "onnxruntime" / "capi"
        if is_frozen()
        else Path(sys.prefix) / "Lib" / "site-packages" / "onnxruntime" / "capi"
    )
    if not (capi / "onnxruntime_providers_cuda.dll").is_file():
        return False

    search_dirs: list[Path] = []
    override = os.environ.get("PHONOMILL_CUDA_DIR")
    if override:
        base = Path(override)
        search_dirs.extend([base, *base.glob("nvidia/*/bin"), *base.glob("*/bin")])
    exe_dir = Path(sys.executable).parent
    for candidate in (
        exe_dir / "cuda",
        exe_dir / "_internal" / "nvidia",
        exe_dir.parent.parent / "phonomill-cuda" / "current",
    ):
        if candidate.is_dir():
            search_dirs.extend([candidate, *candidate.glob("nvidia/*/bin"), *candidate.glob("*/bin")])
    search_dirs.extend((Path(sys.prefix) / "Lib" / "site-packages" / "nvidia").glob("*/bin"))
    for entry in os.environ.get("PATH", "").split(os.pathsep):
        if entry:
            search_dirs.append(Path(entry))

    return any(
        (d / dll).is_file()
        for d in search_dirs
        for dll in ("cublas64_12.dll", "cudnn64_9.dll")
    )


def assets_root() -> Path:
    """Read-only root containing assets/, frontend/dist/, index.html, etc."""
    if is_frozen():
        meipass = getattr(sys, "_MEIPASS", None)
        if meipass:
            return Path(meipass)
        return Path(sys.executable).parent
    return Path(__file__).resolve().parent.parent


def models_dir() -> Path:
    """Writable directory for downloaded models."""
    override = os.environ.get("PHONOMILL_MODELS_DIR")
    if override:
        return Path(override)
    if is_frozen():
        if os.name == "nt":
            base = os.environ.get("LOCALAPPDATA") or os.path.expanduser("~")
            return Path(base) / "Phonomill" / "models"
        base = os.environ.get("XDG_DATA_HOME") or (Path.home() / ".local" / "share")
        return Path(base) / "phonomill" / "models"
    return assets_root() / "models"


def tts_voices_dir() -> Path:
    """Writable directory for registered cloned TTS voice profiles."""
    return MODELS / "tts_voices"


ROOT = assets_root()
MODELS = models_dir()
REGISTRY = json.loads((ROOT / "assets/translations.json").read_text(encoding="utf-8"))
FILES = {}
IDENTITY = {}
LOCK = threading.Lock()
SPEECH = ("q4", "large-q4")
TTS_MODELS = ("supertonic-3", "libra-tts", "audio8-int4")

_SUPERTONIC_BASE = "https://huggingface.co/Supertone/supertonic-3/resolve/main/"
_SUPERTONIC_FILES = {
    "onnx/duration_predictor.onnx": 3700147,
    "onnx/text_encoder.onnx": 36416150,
    "onnx/tts.json": 8253,
    "onnx/unicode_indexer.json": 277676,
    "onnx/vector_estimator.onnx": 256534781,
    "onnx/vocoder.onnx": 101424195,
    "voice_styles/F1.json": 292046,
    "voice_styles/F2.json": 292423,
    "voice_styles/F3.json": 290794,
    "voice_styles/F4.json": 291808,
    "voice_styles/F5.json": 291479,
    "voice_styles/M1.json": 291748,
    "voice_styles/M2.json": 292055,
    "voice_styles/M3.json": 290198,
    "voice_styles/M4.json": 291522,
    "voice_styles/M5.json": 291469,
}

_LIBRA_BASE = "https://huggingface.co/Ekam/Libra-TTS/resolve/main/"
_LIBRA_FILES = {
    "config.json": 5117,
    "tokenizer.json": 11424108,
    "onnx/decoder.onnx": 456334536,
    "onnx/predictor.onnx": 175268473,
    "onnx/talker.onnx": 1110407765,
}

_AUDIO8_BASE = "https://huggingface.co/Edge0/Audio8-TTS-Preview-0.6B-ONNX-INT4/resolve/main/"
_AUDIO8_FILES = {
    "codec_decoder_fp16.onnx": 594319,
    "codec_decoder_fp16.onnx.data": 260741440,
    "config.json": 3,
    "fast_ar_int4.onnx": 156318,
    "fast_ar_int4.onnx.data": 35055104,
    "runtime_manifest.json": 1080,
    "slow_ar_int4.onnx": 900218,
    "slow_ar_int4.onnx.data": 290267090,
    "tokenizer/tokenizer.json": 12217872,
    "registration/codec_encoder_fp16.onnx": 940787,
    "registration/codec_encoder_fp16.onnx.data": 414425088,
    "registration/registration_manifest.json": 165,
}

TTS_META: dict[str, dict] = {
    "supertonic-3": {
        "key": "supertonic-3",
        "name": "Supertonic 3",
        "subtitle": "Fast CPU realtime · 31 languages · 44.1 kHz",
        "repo": "Supertone/supertonic-3",
        "license": "BigScience Open RAIL-M",
        "licenseUrl": "https://huggingface.co/Supertone/supertonic-3/blob/main/LICENSE",
        "licenseNotice": (
            "Subject to BigScience Open RAIL-M Attachment A use-based restrictions "
            "(no unlawful, deceptive, or harmful impersonation)."
        ),
        "sampleRate": 44100,
        "languages": [
            "en", "es", "fr", "de", "it", "pt", "ja", "ko", "ar", "bg", "cs",
            "da", "el", "et", "fi", "hi", "hr", "hu", "id", "lt", "lv", "nl",
            "pl", "ro", "ru", "sk", "sl", "sv", "tr", "uk", "vi",
        ],
        "speedRange": [0.5, 2.0],
        "supportsCloning": False,
        "voices": ["F1", "F2", "F3", "F4", "F5", "M1", "M2", "M3", "M4", "M5"],
        "defaultVoice": "F1",
        "supportedDevices": ["cpu", "cuda", "igpu"],
        "recommendedDevice": "cpu",
    },
    "libra-tts": {
        "key": "libra-tts",
        "name": "Libra-TTS 0.3B",
        "subtitle": "High quality · 16 languages · 24 kHz",
        "repo": "Ekam/Libra-TTS",
        "license": "Apache-2.0",
        "licenseUrl": "https://huggingface.co/Ekam/Libra-TTS/blob/main/LICENSE",
        "licenseNotice": "",
        "sampleRate": 24000,
        "languages": [
            "en", "es", "fr", "de", "it", "pt", "zh", "ja", "ko", "ru",
            "ar", "hi", "pa", "id", "bn", "ur",
        ],
        "speedRange": [0.5, 2.0],
        "supportsCloning": False,
        "voices": ["sofia", "jon", "nina", "bob", "aliya", "maya", "sam", "omar"],
        "defaultVoice": "sofia",
        "supportedDevices": ["cpu", "cuda"],
        "recommendedDevice": "cuda",
    },
    "audio8-int4": {
        "key": "audio8-int4",
        "name": "Audio8 0.6B INT4",
        "subtitle": "High quality + zero-shot voice cloning · 44.1 kHz",
        "repo": "Edge0/Audio8-TTS-Preview-0.6B-ONNX-INT4",
        "license": "Apache-2.0",
        "licenseUrl": "https://github.com/Audio8-AI/Audio8_TTS/blob/master/LICENSE",
        "licenseNotice": "",
        "sampleRate": 44100,
        "languages": ["en", "es", "fr", "de", "it", "pt", "ja", "ko", "nl", "pl", "ru", "ar", "zh"],
        "speedRange": [0.5, 2.0],
        "supportsCloning": True,
        "voices": [],
        "defaultVoice": "",
        "supportedDevices": ["cpu", "cuda"],
        "recommendedDevice": "cpu",
    },
}

FILES["supertonic-3"] = {
    name: {"size": size, "url": _SUPERTONIC_BASE + name} for name, size in _SUPERTONIC_FILES.items()
}
FILES["libra-tts"] = {
    name: {"size": size, "url": _LIBRA_BASE + name} for name, size in _LIBRA_FILES.items()
}
FILES["audio8-int4"] = {
    name: {"size": size, "url": _AUDIO8_BASE + name} for name, size in _AUDIO8_FILES.items()
}
for key in SPEECH:
    spec_path = Path(__file__).with_name(key + ".json")
    if not spec_path.is_file():
        spec_path = ROOT / "phonomill" / f"{key}.json"
    spec = json.loads(spec_path.read_text(encoding="utf-8"))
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
