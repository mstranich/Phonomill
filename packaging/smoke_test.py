"""Smoke test for the packaged Phonomill executable."""

from __future__ import annotations

import os
import subprocess
import sys
import time
from pathlib import Path

import httpx


def run_smoke(exe: Path, models_dir: Path | None = None, port: int = 18333) -> None:
    env = os.environ.copy()
    if models_dir is not None:
        env["PHONOMILL_MODELS_DIR"] = str(models_dir)
    # Force CPU-only check for base smoke test
    env["CUDA_VISIBLE_DEVICES"] = "-1"

    # 1. CLI `models list`
    t0 = time.perf_counter()
    cli = subprocess.run(
        [str(exe), "models", "list"],
        capture_output=True,
        text=True,
        env=env,
        timeout=30,
        check=True,
    )
    cli_ms = (time.perf_counter() - t0) * 1000
    assert "q4" in cli.stdout and "large-q4" in cli.stdout and "supertonic-3" in cli.stdout, cli.stdout
    print(f"[OK] CLI `models list` ({cli_ms:.0f} ms)")

    # 2. Server `--no-open` + HTTP endpoints
    t0 = time.perf_counter()
    proc = subprocess.Popen(
        [str(exe), "--no-open", "--port", str(port)],
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        env=env,
    )
    base = f"http://127.0.0.1:{port}"
    try:
        ready = False
        for _ in range(60):
            if proc.poll() is not None:
                out = proc.stdout.read() if proc.stdout else ""
                raise RuntimeError(f"Server exited early ({proc.returncode}):\n{out}")
            try:
                r = httpx.get(f"{base}/api/models", timeout=2.0)
                if r.status_code == 200:
                    ready = True
                    break
            except httpx.HTTPError:
                time.sleep(0.25)
        if not ready:
            raise RuntimeError("Timed out waiting for packaged server to start")
        srv_ms = (time.perf_counter() - t0) * 1000
        print(f"[OK] Server started ({srv_ms:.0f} ms)")

        # Verify Angular browser build, desktop build, and legacy WebUI are served
        for path in ("/", "/desktop/", "/legacy/", "/api/models", "/api/settings", "/api/tts/status"):
            r = httpx.get(f"{base}{path}", timeout=5.0)
            assert r.status_code == 200, f"{path} returned {r.status_code}"
        print("[OK] Served /, /desktop/, /legacy/, /api/models, /api/settings, /api/tts/status")

        # 3. If q4 model is installed, verify spawned worker loads & runs CPU inference
        inv = httpx.get(f"{base}/api/models", timeout=5.0).json()
        if inv["q4"]["have"] == inv["q4"]["size"]:
            t1 = time.perf_counter()
            headers = {"Origin": base, "X-Phonomill": "1"}
            load_r = httpx.post(
                f"{base}/api/load",
                headers=headers,
                json={"model": "q4", "gpu": False, "half": False, "decoderGpu": False, "threads": 4},
                timeout=60.0,
            )
            assert load_r.status_code == 200, f"load failed: {load_r.status_code} {load_r.text}"
            load_ms = (time.perf_counter() - t1) * 1000
            print(f"[OK] Spawned worker loaded q4 on CPU ({load_ms:.0f} ms)")
            # Unload cleanly
            httpx.post(f"{base}/api/unload", headers=headers, timeout=10.0)
        else:
            print("[SKIP] q4 model not installed; skipping worker inference check")
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            proc.kill()


if __name__ == "__main__":
    exe_path = Path(sys.argv[1]) if len(sys.argv) > 1 else Path("dist/phonomill/phonomill.exe")
    models_path = Path(sys.argv[2]) if len(sys.argv) > 2 else None
    run_smoke(exe_path, models_path)
