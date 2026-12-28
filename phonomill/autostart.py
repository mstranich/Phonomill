"""User-space automatic startup at sign-in (no elevation required)."""

from __future__ import annotations

import os
import sys
from pathlib import Path

APP_NAME = "Phonomill"
_WIN_RUN_KEY = r"Software\Microsoft\Windows\CurrentVersion\Run"


def is_supported() -> bool:
    return os.name == "nt" or os.name == "posix"


def _stable_scoop_exe(exe: Path) -> Path:
    """Prefer the stable Scoop `current` junction over a versioned directory."""
    if os.name != "nt":
        return exe
    # Typical Scoop layout: <scoop>/apps/phonomill/<version>/phonomill-gui.exe
    # Keep the path unresolved so junctions like `current` stay intact.
    if exe.parent.name.lower() == "current":
        return exe
    current_candidate = exe.parent.parent / "current" / exe.name
    if current_candidate.is_file():
        return current_candidate
    return exe


def command_line() -> str:
    exe = Path(sys.executable)
    if getattr(sys, "frozen", False):
        if os.name == "nt":
            exe = _stable_scoop_exe(exe)
        return f'"{exe}" --tray'
    serve_py = Path(__file__).resolve().parent.parent / "serve.py"
    if os.name == "nt":
        pythonw = exe.with_name("pythonw.exe")
        if pythonw.is_file():
            exe = pythonw
    return f'"{exe}" "{serve_py}" --tray'


def _xdg_desktop_file() -> Path:
    base = os.environ.get("XDG_CONFIG_HOME") or str(Path.home() / ".config")
    return Path(base) / "autostart" / "phonomill.desktop"


def _win_read_run() -> str | None:
    import winreg

    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, _WIN_RUN_KEY, 0, winreg.KEY_READ) as key:
            value, _ = winreg.QueryValueEx(key, APP_NAME)
            return str(value)
    except FileNotFoundError:
        return None


def _win_write_run(value: str | None) -> None:
    import winreg

    with winreg.OpenKey(winreg.HKEY_CURRENT_USER, _WIN_RUN_KEY, 0, winreg.KEY_SET_VALUE) as key:
        if value is None:
            try:
                winreg.DeleteValue(key, APP_NAME)
            except FileNotFoundError:
                pass
        else:
            winreg.SetValueEx(key, APP_NAME, 0, winreg.REG_SZ, value)


def is_enabled() -> bool:
    if os.name == "nt":
        try:
            return bool(_win_read_run())
        except OSError:
            return False
    return _xdg_desktop_file().is_file()


def set_enabled(enabled: bool) -> bool:
    if type(enabled) is not bool:
        raise ValueError("enabled must be a boolean.")
    if os.name == "nt":
        _win_write_run(command_line() if enabled else None)
        return enabled
    entry = _xdg_desktop_file()
    if enabled:
        entry.parent.mkdir(parents=True, exist_ok=True)
        entry.write_text(
            "[Desktop Entry]\n"
            "Type=Application\n"
            f"Name={APP_NAME}\n"
            f"Exec={command_line()}\n"
            "Terminal=false\n"
            "X-GNOME-Autostart-enabled=true\n",
            encoding="utf-8",
        )
    elif entry.exists():
        entry.unlink()
    return enabled
