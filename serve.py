"""Earforge local launcher and model installer."""

import argparse
import socket
import threading
import webbrowser

from earforge.catalog import FILES, install, inventory


def main():
    parser = argparse.ArgumentParser(description="Earforge")
    parser.add_argument("-p", "--port", type=int, help="Default: first free port from 8000 to 8009")
    parser.add_argument(
        "--webui", action="store_true", help="Open the browser instead of the desktop app"
    )
    parser.add_argument("--no-open", action="store_true", help="Start only the server")
    parser.add_argument("--host", choices=["localhost", "127.0.0.1"], default="127.0.0.1")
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

    from earforge.app import app

    with socket.socket() as listener:
        for port in [args.port] if args.port is not None else range(8000, 8010):
            try:
                listener.bind((args.host, port))
                break
            except OSError as exc:
                print(f"Port {port} unavailable ({exc})")
        else:
            parser.error("No free port. Specify another port with --port.")
        port = listener.getsockname()[1]
        url = f"http://localhost:{port}/"
        print(f"Serving Earforge at {url}", flush=True)
        config = uvicorn.Config(app, host=args.host, port=port, ws_max_size=3000000, access_log=False)
        server = uvicorn.Server(config)
        if args.webui or args.no_open:
            if not args.no_open:
                threading.Timer(1, webbrowser.open, args=(url,)).start()
            server.run(sockets=[listener])
        else:
            from earforge import desktop

            desktop.run(server, [listener], url, desktop.storage_dir())


if __name__ == "__main__":
    main()
