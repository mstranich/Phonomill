"""Launch the installed CPU server without Node in an isolated uv environment."""

import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import wave
from pathlib import Path
from time import perf_counter as now

import httpx
import numpy as np
import psutil
from websockets.sync.client import connect


def measure(proc, stop, stats):
    while not stop.wait(0.05):
        try:
            tree = [proc, *proc.children(recursive=True)]
            stats["children"].update(c.name() for c in tree)
            stats["MiB"] = max(stats["MiB"], round(sum(c.memory_info().rss for c in tree) / 2**20))
        except psutil.Error:
            pass


def probe(url, start):
    path = "/v1/audio/transcriptions"
    with httpx.Client(base_url=url, timeout=90, trust_env=False) as client:
        for _ in range(100):
            try:
                usage = client.get("/api/usage").raise_for_status().json()
                assert usage["gpu"] is None
                break
            except httpx.ConnectError:
                time.sleep(0.05)
        else:
            raise TimeoutError("Server startup failed")
        print("startup", now() - start, flush=True)
        wav = Path("assets/bench.wav").read_bytes()
        for _ in range(4):
            t = now()
            r = client.post(
                path,
                files={"file": ("bench.wav", wav)},
                data={"model": "nano", "language": "en", "response_format": "srt"},
            )
            assert "blogs" in r.raise_for_status().text and "-->" in r.text
            print("SRT", now() - t, flush=True)
        with wave.open("assets/bench.wav") as f:
            pcm = np.frombuffer(f.readframes(6 * 16000), "<i2").astype("f") / 32768
        with connect(url.replace("http:", "ws:") + path, proxy=None) as ws:
            ws.send(json.dumps({"type": "start", "model": "nano", "language": "en"}))
            assert json.loads(ws.recv())["type"] == "ready"
            t = now()

            def send():
                for i in range(0, len(pcm), 1600):
                    time.sleep(max(0, t + (i + 1600) / 16000 - now()))
                    ws.send(pcm[i : i + 1600].tobytes())
                ws.send(json.dumps({"type": "end"}))

            sender = threading.Thread(target=send)
            sender.start()
            first = final = None
            while True:
                event = json.loads(ws.recv(timeout=30))
                if event["type"] == "done":
                    break
                assert event["type"] in ("partial", "final"), event
                if event["type"] == "partial" and event["text"] and first is None:
                    first = now() - t
                if event["type"] == "final":
                    assert event["words"] and "blogs" in event["text"]
                    final = now() - t - 6
            sender.join()
            assert first and final is not None
            print("first partial / flush", first, final, flush=True)
        for src, dst, text, expected in [
            ("en", "es", "Hello world.", "Hola mundo."),
            ("es", "fr", "Hola mundo.", "Bonjour le monde."),
        ]:
            r = client.post(
                "/api/translate",
                headers={"x-phonomill": "1"},
                json={"from": src, "to": dst, "texts": [text]},
            )
            assert r.raise_for_status().json()["texts"] == [expected], r.text


def run():
    with tempfile.TemporaryDirectory() as tmp:
        venv = Path(tmp) / "runtime"
        env = {**os.environ, "UV_PROJECT_ENVIRONMENT": str(venv), "CUDA_VISIBLE_DEVICES": "-1"}
        env.pop("VIRTUAL_ENV", None)
        subprocess.run(["uv", "sync", "--offline", "--locked", "--no-dev"], env=env, check=True)
        env["PATH"] = os.pathsep.join(
            d for d in env["PATH"].split(os.pathsep) if d and not shutil.which("node", path=d)
        )
        assert not shutil.which("node", path=env["PATH"])
        exe = venv / ("Scripts/phonomill.exe" if os.name == "nt" else "bin/phonomill")
        t = now()
        with subprocess.Popen(
            [exe, "--no-open", "--port", "0"], stdout=subprocess.PIPE, text=True, env=env
        ) as server:
            proc = psutil.Process(server.pid)
            stats = {"MiB": 0, "children": set()}
            stop = threading.Event()
            monitor = threading.Thread(target=measure, args=(proc, stop, stats), daemon=True)
            monitor.start()
            try:
                line = server.stdout.readline()
                assert line.startswith("Serving Phonomill"), line
                url = line.split()[-1].rstrip("/").replace("localhost", "127.0.0.1")
                probe(url, t)
                print("API", stats, flush=True)
                subprocess.run(
                    [sys.executable, "-X", "utf8", "tests/browser.py"],
                    env={**os.environ, "PHONOMILL_TEST_URL": url},
                    check=True,
                )
                print("WebUI", stats)
                assert not any("node" in name.lower() for name in stats["children"])
            finally:
                stop.set()
                monitor.join()
                for child in reversed(proc.children(recursive=True)):
                    child.terminate()
                server.terminate()
                server.wait()


if __name__ == "__main__":
    run()
