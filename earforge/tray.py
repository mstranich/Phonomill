"""System tray controller for the single-process Earforge app.

``pystray`` and ``PIL`` are imported lazily so this module can be imported
safely on headless systems and in unit tests.
"""

from __future__ import annotations

from pathlib import Path
from typing import Callable

ICON_PATH = Path(__file__).resolve().parent.parent / "assets" / "earforge.ico"


def _model_label(model_key: str | None) -> str:
    if not model_key:
        return "Unloaded"
    if model_key == "q4":
        return "Nano"
    if model_key == "large-q4":
        return "Cohere 2B"
    return model_key


def build_icon_image(active_http: bool = False, model_loaded: bool = False):
    """Load the Earforge app icon as a 64x64 RGBA image with optional status dot."""
    from PIL import Image, ImageDraw

    size = 64
    if ICON_PATH.is_file():
        with Image.open(ICON_PATH) as src:
            img = src.convert("RGBA").resize((size, size), Image.Resampling.LANCZOS)
    else:
        img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
        draw = ImageDraw.Draw(img)
        draw.rounded_rectangle((2, 2, 62, 62), radius=14, fill=(43, 89, 195, 255))
        for x, y, h in (
            (11, 25, 14),
            (20, 19, 26),
            (29, 13, 38),
            (38, 21, 22),
            (47, 26, 12),
        ):
            draw.rounded_rectangle((x, y, x + 5, y + h), radius=2, fill=(255, 255, 255, 255))

    if active_http or model_loaded:
        draw = ImageDraw.Draw(img)
        dot_color = (21, 128, 61, 255) if active_http else (127, 162, 240, 255)
        draw.ellipse((44, 44, 60, 60), fill=dot_color, outline=(255, 255, 255, 255), width=2)

    return img


class TrayController:
    """Manages the Earforge system tray icon and dynamic context menu."""

    def __init__(
        self,
        *,
        on_open_desktop: Callable[[], None],
        on_open_webui: Callable[[], None],
        on_unload_model: Callable[[], None],
        on_quit: Callable[[], None],
        get_status: Callable[[], dict],
    ):
        self._on_open_desktop = on_open_desktop
        self._on_open_webui = on_open_webui
        self._on_unload_model = on_unload_model
        self._on_quit = on_quit
        self._get_status = get_status
        self._icon = None

    def status_text(self) -> str:
        st = self._get_status()
        http_part = (
            f"HTTP: :{st['http_port']}" if st.get("http_running") and st.get("http_port") else "HTTP: Off"
        )
        model_part = f"Model: {_model_label(st.get('model_loaded'))}"
        return f"{http_part} · {model_part}"

    def _build_menu(self):
        import pystray

        return pystray.Menu(
            pystray.MenuItem(lambda _: self.status_text(), None, enabled=False),
            pystray.Menu.SEPARATOR,
            pystray.MenuItem("Open Earforge", lambda *_: self._on_open_desktop(), default=True),
            pystray.MenuItem(
                "Open WebUI",
                lambda *_: self._on_open_webui(),
                enabled=lambda _: bool(self._get_status().get("http_running")),
            ),
            pystray.MenuItem(
                "Unload model",
                lambda *_: self._on_unload_model(),
                enabled=lambda _: bool(self._get_status().get("model_loaded")),
            ),
            pystray.Menu.SEPARATOR,
            pystray.MenuItem("Quit", lambda *_: self._on_quit()),
        )

    def start(self) -> bool:
        try:
            import pystray

            st = self._get_status()
            image = build_icon_image(
                active_http=bool(st.get("http_running")),
                model_loaded=bool(st.get("model_loaded")),
            )
            self._icon = pystray.Icon(
                "earforge",
                image,
                "Earforge",
                menu=self._build_menu(),
            )
            self._icon.run_detached()
            return True
        except Exception as exc:  # noqa: BLE001 - tray is optional in headless environments
            print(f"Could not start system tray icon: {exc}", flush=True)
            self._icon = None
            return False

    def refresh(self) -> None:
        if self._icon is None:
            return
        try:
            st = self._get_status()
            self._icon.icon = build_icon_image(
                active_http=bool(st.get("http_running")),
                model_loaded=bool(st.get("model_loaded")),
            )
            self._icon.update_menu()
        except Exception:  # noqa: BLE001
            pass

    def stop(self) -> None:
        icon = self._icon
        self._icon = None
        if icon is not None:
            try:
                icon.stop()
            except Exception:  # noqa: BLE001
                pass
