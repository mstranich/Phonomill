"""Phonomill local launcher and model installer."""

import argparse
import multiprocessing
import os
import socket
import sys
import threading
import webbrowser

from phonomill import __version__
from phonomill.catalog import FILES, install, inventory
from phonomill.settings import SettingsStore


def _ensure_stdio():
    """Windowed frozen builds have no console; attach to parent console if present."""
    if os.name == "nt" and getattr(sys, "frozen", False) and sys.stdout is None:
        try:
            import ctypes

            if ctypes.windll.kernel32.AttachConsole(-1):
                sys.stdout = open("CONOUT$", "w", encoding="utf-8", errors="replace")  # noqa: SIM115
                sys.stderr = open("CONOUT$", "w", encoding="utf-8", errors="replace")  # noqa: SIM115
                return
        except Exception:  # noqa: BLE001
            pass
    if sys.stdout is None:
        sys.stdout = open(os.devnull, "w", encoding="utf-8")  # noqa: SIM115
    if sys.stderr is None:
        sys.stderr = open(os.devnull, "w", encoding="utf-8")  # noqa: SIM115


def main():
    multiprocessing.freeze_support()
    _ensure_stdio()
    parser = argparse.ArgumentParser(description="Phonomill")
    parser.add_argument("-V", "--version", action="version", version=f"Phonomill {__version__}")
    parser.add_argument("-p", "--port", type=int, help="Port for --webui / --no-open mode")
    parser.add_argument(
        "--webui", action="store_true", help="Open the browser instead of the desktop app"
    )
    parser.add_argument("--no-open", action="store_true", help="Start only the server")
    parser.add_argument(
        "--tray", action="store_true", help="Start minimized in the system tray"
    )
    parser.add_argument("--host", choices=["localhost", "127.0.0.1", "0.0.0.0"], default="127.0.0.1")
    sub = parser.add_subparsers()
    models = sub.add_parser("models")
    models.add_argument("action", choices=["list", "install"])
    models.add_argument("ids", nargs="*")
    args = parser.parse_args()
    if hasattr(args, "action"):
        if args.action == "install":
            if not args.ids or any(k not in FILES for k in args.ids):
                parser.error("Choose one or more IDs from models list")
            for key in args.ids:
                install(
                    key,
                    lambda got, size, key=key: print(f"\r{key}: {got / size:.1%}", end="", flush=True),
                )
                print()
        else:
            for key, item in inventory().items():
                print(f"{key:12} {item['have'] / 1e6:.1f} of {item['size'] / 1e6:.1f} MB")
        return

    import uvicorn

    from phonomill import app as app_mod

    settings_store = SettingsStore()
    desktop_mode = not (args.webui or args.no_open)

    with socket.socket() as listener:
        if desktop_mode:
            # Prefer a stable loopback port so WebView2 keeps the same origin
            # and remembers microphone permissions across restarts.
            bind_host = "127.0.0.1"
            for port in (*range(18232, 18242), 0):
                try:
                    listener.bind((bind_host, port))
                    break
                except OSError:
                    if port == 0:
                        raise
        else:
            preferred = args.port if args.port is not None else int(settings_store.get()["port"])
            ports = [preferred] if args.port is not None else [preferred, *range(8232, 8242)]
            bind_host = args.host
            for port in ports:
                try:
                    listener.bind((bind_host, port))
                    break
                except OSError as exc:
                    print(f"Port {port} unavailable ({exc})")
            else:
                parser.error("No free port. Specify another port with --port.")

        port = listener.getsockname()[1]
        url = f"http://localhost:{port}/"
        if desktop_mode:
            app_mod._internal_port = port
            app_mod.init_desktop_token()
        else:
            print(f"Serving Phonomill at {url}", flush=True)
        config = uvicorn.Config(
            app_mod.app,
            host=bind_host,
            port=port,
            ws_max_size=3000000,
            access_log=False,
            timeout_graceful_shutdown=3,
        )
        server = uvicorn.Server(config)

        if desktop_mode:
            cfg = settings_store.get()
            if cfg["apiEnabled"]:
                try:
                    app_mod.public_listener.reconfigure(
                        app_mod.app,
                        enabled=True,
                        port=int(cfg["port"]),
                        lan_enabled=bool(cfg["lanEnabled"]),
                        internet_enabled=bool(cfg["internetEnabled"]),
                    )
                except OSError as exc:
                    print(f"Could not start public API listener: {exc}", flush=True)
            from phonomill import desktop

            desktop.run(server, [listener], url, desktop.storage_dir(), start_hidden=args.tray)
        else:
            if not args.no_open:
                threading.Timer(1, webbrowser.open, args=(url,)).start()
            server.run(sockets=[listener])


if __name__ == "__main__":
    main()
