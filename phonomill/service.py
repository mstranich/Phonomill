"""Hot-swappable public API/WebUI listener sharing the single Phonomill Runtime."""

from __future__ import annotations

import ipaddress
import socket
import threading
import time

import uvicorn

from .settings import SettingsStore

LOOPBACK_HOST = "127.0.0.1"
ALL_INTERFACES = "0.0.0.0"


def detect_lan_ip() -> str | None:
    """Return the host's primary LAN IPv4 address without sending network traffic."""
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
            sock.connect(("8.8.8.8", 80))
            ip = sock.getsockname()[0]
            if ip and not ip.startswith("127."):
                return ip
    except OSError:
        pass
    return None


def is_loopback(client_host: str | None) -> bool:
    """Return True if client_host is a loopback address."""
    if not client_host:
        return False
    if client_host == "localhost":
        return True
    try:
        return ipaddress.ip_address(client_host).is_loopback
    except ValueError:
        return False


def capabilities_for_scope(scope: str) -> dict:
    """Return the permission flags exposed to clients for a trust scope."""
    is_desktop = scope == "desktop"
    is_local = scope in ("desktop", "localhost")
    return {
        "scope": scope,
        "canManageService": is_local,
        "canToggleApi": is_desktop,
        "canManageAutostart": is_local,
        "canManageModels": is_local,
        "canManageDevice": is_local,
        "canControlEngine": is_local,
        "canManageOnline": is_desktop,
        "canManageBatch": is_desktop,
        "canManageWatch": is_desktop,
        "canAccessServerMedia": is_local,
    }


def is_client_allowed(
    client_host: str | None, *, lan_enabled: bool, internet_enabled: bool
) -> bool:
    """Check whether an incoming client IP is allowed under the current network scope."""
    if not client_host or client_host in ("localhost", "testclient"):
        return True
    try:
        ip = ipaddress.ip_address(client_host)
    except ValueError:
        return False
    if ip.is_loopback:
        return True
    if internet_enabled and lan_enabled:
        return True
    if lan_enabled and (ip.is_private or ip.is_link_local):
        return True
    return False


class PublicListener:
    """Manages an optional public uvicorn listener in the same process as Desktop."""

    def __init__(self):
        self._lock = threading.RLock()
        self._server: uvicorn.Server | None = None
        self._thread: threading.Thread | None = None
        self._socket: socket.socket | None = None
        self._host: str | None = None
        self._port: int | None = None
        self.last_error: str | None = None

    @property
    def running(self) -> bool:
        with self._lock:
            return bool(self._thread and self._thread.is_alive() and self._server)

    def start(self, app, host: str, port: int) -> None:
        with self._lock:
            if self.running and self._host == host and self._port == port:
                return
            self.stop()
            sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                sock.bind((host, port))
            except OSError as exc:
                sock.close()
                self.last_error = f"Port {port} is unavailable ({exc})"
                raise
            config = uvicorn.Config(
                app,
                host=host,
                port=port,
                ws_max_size=3000000,
                access_log=False,
                timeout_graceful_shutdown=3,
                lifespan="off",
            )
            server = uvicorn.Server(config)
            # Secondary listener shares the already-running FastAPI lifespan.
            server.install_signal_handlers = lambda: None
            thread = threading.Thread(target=server.run, kwargs={"sockets": [sock]}, daemon=True)
            thread.start()
            deadline = time.monotonic() + 10.0
            while not server.started:
                if not thread.is_alive():
                    sock.close()
                    self.last_error = f"Public listener failed to start on {host}:{port}"
                    raise OSError(self.last_error)
                if time.monotonic() >= deadline:
                    server.should_exit = True
                    sock.close()
                    self.last_error = f"Timed out starting listener on {host}:{port}"
                    raise OSError(self.last_error)
                time.sleep(0.05)
            self._server = server
            self._thread = thread
            self._socket = sock
            self._host = host
            self._port = port
            self.last_error = None

    def stop(self) -> None:
        with self._lock:
            server = self._server
            thread = self._thread
            sock = self._socket
            self._server = None
            self._thread = None
            self._socket = None
            self._host = None
            self._port = None
        if server is not None:
            server.should_exit = True
        if thread is not None and thread.is_alive():
            thread.join(timeout=4)
            if thread.is_alive() and server is not None:
                server.force_exit = True
                thread.join(timeout=2)
        if sock is not None:
            try:
                sock.close()
            except OSError:
                pass

    def reconfigure(
        self,
        app,
        *,
        enabled: bool,
        port: int,
        lan_enabled: bool,
        internet_enabled: bool,
    ) -> None:
        with self._lock:
            if not enabled:
                self.stop()
                self.last_error = None
                return
            host = ALL_INTERFACES if lan_enabled else LOOPBACK_HOST
            self.start(app, host, port)

    def status(self, settings_store: SettingsStore) -> dict:
        with self._lock:
            saved = settings_store.get()
            port = int(saved["port"])
            lan_enabled = bool(saved["lanEnabled"])
            internet_enabled = bool(saved["internetEnabled"])
            is_up = self.running
            bound_port = self._port if is_up else port
            lan_ip = detect_lan_ip() if lan_enabled else None
            return {
                "running": is_up,
                "host": self._host if is_up else (ALL_INTERFACES if lan_enabled else LOOPBACK_HOST),
                "port": port,
                "activePort": self._port if is_up else None,
                "url": f"http://{LOOPBACK_HOST}:{bound_port}",
                "lanIp": lan_ip,
                "lanUrl": f"http://{lan_ip}:{bound_port}" if lan_ip else None,
                "apiEnabled": bool(saved["apiEnabled"]),
                "lanEnabled": lan_enabled,
                "internetEnabled": internet_enabled,
                "error": self.last_error,
            }
