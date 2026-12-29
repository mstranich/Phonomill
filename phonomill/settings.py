"""Persistent server settings stored atomically as TOML."""

from __future__ import annotations

import os
import tempfile
import threading
import tomllib
from pathlib import Path

from . import catalog

DEFAULT_SETTINGS: dict[str, object] = {
    "model": "q4",
    "gpu": False,
    "half": True,
    "decoderGpu": False,
    "threads": 4,
    "idleSeconds": 600,
    "apiEnabled": False,
    "port": 8232,
    "lanEnabled": False,
    "internetEnabled": False,
    "youtubeEnabled": False,
    "ytDlpPath": "",
    "onlineDownloadsDir": "",
    "onlineMaxMb": 500,
    "onlineTimeoutSec": 600,
    "ttsModel": "supertonic-3",
    "ttsDevice": "cpu",
    "ttsThreads": 4,
    "ttsIdleSeconds": 600,
    "ttsVoice": "F1",
    "ttsLanguage": "es",
    "ttsSpeed": 1.0,
}

# Mapping between API camelCase keys and TOML snake_case keys.
_TOML_KEYS = {
    "model": "model",
    "gpu": "gpu",
    "half": "half",
    "decoderGpu": "decoder_gpu",
    "threads": "threads",
    "idleSeconds": "idle_seconds",
    "apiEnabled": "api_enabled",
    "port": "port",
    "lanEnabled": "lan_enabled",
    "internetEnabled": "internet_enabled",
    "youtubeEnabled": "youtube_enabled",
    "ytDlpPath": "yt_dlp_path",
    "onlineDownloadsDir": "online_downloads_dir",
    "onlineMaxMb": "online_max_mb",
    "onlineTimeoutSec": "online_timeout_sec",
    "ttsModel": "tts_model",
    "ttsDevice": "tts_device",
    "ttsThreads": "tts_threads",
    "ttsIdleSeconds": "tts_idle_seconds",
    "ttsVoice": "tts_voice",
    "ttsLanguage": "tts_language",
    "ttsSpeed": "tts_speed",
}
_API_KEYS = {v: k for k, v in _TOML_KEYS.items()}


class SettingsError(ValueError):
    """Raised when settings data fails validation."""


def default_settings_path() -> Path:
    env = os.environ.get("PHONOMILL_SETTINGS")
    if env:
        return Path(env)
    if os.name == "nt":
        base = os.environ.get("APPDATA") or str(Path.home() / "AppData" / "Roaming")
        return Path(base) / "Phonomill" / "settings.toml"
    base = os.environ.get("XDG_CONFIG_HOME") or str(Path.home() / ".config")
    return Path(base) / "phonomill" / "settings.toml"


def validate(data: dict) -> dict:
    if not isinstance(data, dict):
        raise SettingsError("Settings must be a mapping.")
    merged = {**DEFAULT_SETTINGS, **data}
    model = merged["model"]
    if model not in catalog.SPEECH:
        raise SettingsError(f"Unknown speech model: {model!r}")
    for key in ("gpu", "half", "decoderGpu"):
        if type(merged[key]) is not bool:
            raise SettingsError(f"{key} must be a boolean.")
    threads = merged["threads"]
    if type(threads) is not int or not 1 <= threads <= 64:
        raise SettingsError("threads must be an integer from 1 to 64.")
    idle = merged["idleSeconds"]
    if type(idle) is not int or not 0 <= idle <= 86400:
        raise SettingsError("idleSeconds must be an integer from 0 to 86400.")
    for key in ("apiEnabled", "lanEnabled", "internetEnabled", "youtubeEnabled"):
        if type(merged[key]) is not bool:
            raise SettingsError(f"{key} must be a boolean.")
    for key in ("ytDlpPath", "onlineDownloadsDir"):
        if not isinstance(merged[key], str):
            raise SettingsError(f"{key} must be a string.")
    max_mb = merged["onlineMaxMb"]
    if type(max_mb) is not int or not 10 <= max_mb <= 10240:
        raise SettingsError("onlineMaxMb must be an integer from 10 to 10240.")
    timeout_sec = merged["onlineTimeoutSec"]
    if type(timeout_sec) is not int or not 30 <= timeout_sec <= 7200:
        raise SettingsError("onlineTimeoutSec must be an integer from 30 to 7200.")
    port = merged["port"]
    if type(port) is not int or not 1024 <= port <= 65535:
        raise SettingsError("port must be an integer from 1024 to 65535.")
    lan = merged["lanEnabled"]
    internet = merged["internetEnabled"] if lan else False
    tts_model = merged["ttsModel"]
    if tts_model not in catalog.TTS_MODELS:
        raise SettingsError(f"Unknown TTS model: {tts_model!r}")
    tts_device = str(merged["ttsDevice"]).strip().lower()
    if tts_device not in ("cpu", "cuda", "igpu"):
        raise SettingsError(f"Unknown TTS device: {tts_device!r}")
    tts_threads = merged["ttsThreads"]
    if type(tts_threads) is not int or not 1 <= tts_threads <= 64:
        raise SettingsError("ttsThreads must be an integer from 1 to 64.")
    tts_idle = merged["ttsIdleSeconds"]
    if type(tts_idle) is not int or not 0 <= tts_idle <= 86400:
        raise SettingsError("ttsIdleSeconds must be an integer from 0 to 86400.")
    for key in ("ttsVoice", "ttsLanguage"):
        if not isinstance(merged[key], str):
            raise SettingsError(f"{key} must be a string.")
    tts_speed = merged["ttsSpeed"]
    if isinstance(tts_speed, bool) or not isinstance(tts_speed, (int, float)) or not 0.5 <= float(tts_speed) <= 2.0:
        raise SettingsError("ttsSpeed must be a number from 0.5 to 2.0.")
    return {
        "model": model,
        "gpu": merged["gpu"],
        "half": merged["half"],
        "decoderGpu": merged["decoderGpu"],
        "threads": threads,
        "idleSeconds": idle,
        "apiEnabled": merged["apiEnabled"],
        "port": port,
        "lanEnabled": lan,
        "internetEnabled": internet,
        "youtubeEnabled": merged["youtubeEnabled"],
        "ytDlpPath": merged["ytDlpPath"].strip(),
        "onlineDownloadsDir": merged["onlineDownloadsDir"].strip(),
        "onlineMaxMb": max_mb,
        "onlineTimeoutSec": timeout_sec,
        "ttsModel": tts_model,
        "ttsDevice": tts_device,
        "ttsThreads": tts_threads,
        "ttsIdleSeconds": tts_idle,
        "ttsVoice": merged["ttsVoice"].strip(),
        "ttsLanguage": merged["ttsLanguage"].strip(),
        "ttsSpeed": round(float(tts_speed), 2),
    }


def _to_toml(settings: dict) -> str:
    lines = ["[engine]"]
    for api_key, toml_key in _TOML_KEYS.items():
        val = settings[api_key]
        if isinstance(val, bool):
            encoded = "true" if val else "false"
        elif isinstance(val, (int, float)):
            encoded = str(val)
        else:
            escaped = str(val).replace("\\", "\\\\").replace('"', '\\"')
            encoded = f'"{escaped}"'
        lines.append(f"{toml_key} = {encoded}")
    return "\n".join(lines) + "\n"


def _from_toml(raw: dict) -> dict:
    section = raw.get("engine", raw)
    if not isinstance(section, dict):
        raise SettingsError("Invalid [engine] section in settings.toml.")
    out: dict = {}
    for key, value in section.items():
        api_key = _API_KEYS.get(key, key)
        if api_key in _TOML_KEYS:
            out[api_key] = value
    return out


class SettingsStore:
    """Thread-safe atomic TOML settings store preserving the last valid config."""

    def __init__(self, path: Path | None = None):
        self.path = Path(path) if path is not None else default_settings_path()
        self._lock = threading.RLock()
        self._current = dict(DEFAULT_SETTINGS)
        self.last_error: str | None = None
        self.load()

    def load(self) -> dict:
        with self._lock:
            if not self.path.is_file():
                self.last_error = None
                return dict(self._current)
            try:
                parsed = tomllib.loads(self.path.read_text(encoding="utf-8"))
                self._current = validate(_from_toml(parsed))
                self.last_error = None
            except (OSError, tomllib.TOMLDecodeError, SettingsError) as exc:
                self.last_error = str(exc)
            return dict(self._current)

    def get(self) -> dict:
        with self._lock:
            return dict(self._current)

    def save(self, updates: dict) -> dict:
        if not isinstance(updates, dict):
            raise SettingsError("Settings update must be a mapping.")
        with self._lock:
            candidate = validate({**self._current, **updates})
            content = _to_toml(candidate)
            self.path.parent.mkdir(parents=True, exist_ok=True)
            fd, tmp_name = tempfile.mkstemp(dir=self.path.parent, suffix=".tmp")
            tmp_path = Path(tmp_name)
            try:
                with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as fh:
                    fh.write(content)
                os.replace(tmp_path, self.path)
            except BaseException:
                if tmp_path.exists():
                    tmp_path.unlink(missing_ok=True)
                raise
            self._current = candidate
            self.last_error = None
            return dict(self._current)
