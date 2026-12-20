"""Capability probe for pywebview as a desktop host.

Serves a probe page (stdlib HTTP server with Range support), opens it in a
pywebview window, collects media/API capabilities via evaluate_js and writes
the result as JSON to --out. Exits 0; a 60 s watchdog force-exits with code 2.

Run: uv run docs/research/desktop_probe.py --out <path.json>
"""

import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from string import Template

import psutil
import webview

REPO = Path(__file__).resolve().parents[2]
WAV = REPO / "assets" / "bench.wav"
WATCHDOG_S = 60
POLL_S = 40
FILES = {}
STATE = {}


PAGE_TEMPLATE = Template(
    """<!doctype html>
<html>
<head><meta charset="utf-8"><title>desktop probe</title></head>
<body>
<audio id="aud" src="/assets/bench.wav" preload="auto"></audio>
${video}
<script>
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function probePlayback(el) {
  const out = {duration: null, supported: false, advanced: false, seeked: false, mutedRetry: false};
  try {
    if (el.readyState < 1) {
      await new Promise((resolve) => {
        el.addEventListener('loadedmetadata', resolve, {once: true});
        setTimeout(resolve, 5000);
      });
    }
    out.duration = el.duration;
    out.supported = Number.isFinite(el.duration) && el.duration > 0;
    let playError = null;
    try { await el.play(); } catch (error) { playError = error.name; }
    if (playError) {
      // Autoplay policies can block unmuted playback; muted playback still exercises the pipeline.
      el.muted = true;
      out.mutedRetry = true;
      try { await el.play(); } catch (error) { out.mutedPlayError = error.name; }
    }
    await sleep(900);
    out.advanced = el.currentTime > 0.05;
    el.pause();
    const middle = el.duration / 2;
    el.currentTime = middle;
    await sleep(700);
    out.seeked = Math.abs(el.currentTime - middle) <= Math.max(0.5, middle * 0.05);
  } catch (error) {
    out.error = String(error);
  }
  return out;
}

window.__probeResult = null;
(async () => {
  const out = {};
  out.userAgent = navigator.userAgent;
  out.brands = navigator.userAgentData ? navigator.userAgentData.brands : null;
  out.isSecureContext = window.isSecureContext;
  out.hasFocus = document.hasFocus();
  out.mediaDevices = 'mediaDevices' in navigator;
  const md = navigator.mediaDevices;
  out.getUserMedia = typeof (md && md.getUserMedia) === 'function';
  out.getDisplayMedia = typeof (md && md.getDisplayMedia) === 'function';
  out.documentPictureInPicture = 'documentPictureInPicture' in window;
  out.requestPictureInPicture = 'requestPictureInPicture' in HTMLVideoElement.prototype;

  const types = {
    'video/mp4; codecs="avc1.42E01E,mp4a.40.2"': 'mp4H264',
    'video/webm; codecs="vp9"': 'webmVp9',
    'audio/mpeg': 'mp3',
    'audio/flac': 'flac',
    'audio/ogg': 'ogg',
  };
  out.canPlayType = {};
  const probeVideo = document.createElement('video');
  for (const [mime, label] of Object.entries(types)) {
    out.canPlayType[label] = probeVideo.canPlayType(mime);
  }

  out.audio = await probePlayback(document.getElementById('aud'));
  out.video = ${video_probe};
  out.gum = await new Promise((resolve) => {
    let settled = false;
    const finish = (result) => { if (!settled) { settled = true; resolve(result); } };
    md.getUserMedia({audio: true}).then((stream) => {
      const tracks = stream.getTracks().length;
      stream.getTracks().forEach((track) => track.stop());
      finish({resolved: true, tracks});
    }).catch((error) => finish({resolved: false, errorName: error.name}));
    setTimeout(() => finish({resolved: false, errorName: 'TimeoutError', timeout: true}), 8000);
  });

  out.indexedDB = await new Promise((resolve) => {
    const request = indexedDB.open('desktop_probe', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('kv');
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction('kv', 'readwrite');
      tx.objectStore('kv').put('idb-roundtrip', 'probe-value');
      tx.oncomplete = () => {
        const get = db.transaction('kv', 'readonly').objectStore('kv').get('probe-value');
        get.onsuccess = () => resolve({ok: get.result === 'idb-roundtrip'});
        get.onerror = () => resolve({ok: false});
      };
      tx.onerror = () => resolve({ok: false, error: tx.error && tx.error.name});
    };
    request.onerror = () => resolve({ok: false, error: request.error && request.error.name});
  });

  window.__probeResult = out;
})();
</script>
</body>
</html>
"""
)


class ProbeHandler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        pass

    def do_GET(self):
        if self.path == "/":
            body = PAGE.encode()
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return

        path = FILES.get(self.path)
        if path is None:
            self.send_error(404)
            return
        self.serve_file(path)

    def serve_file(self, path):
        size = os.path.getsize(path)
        ctype = "audio/wav" if path.endswith(".wav") else "video/mp4"
        start, end, partial = 0, size - 1, False

        range_header = self.headers.get("Range")
        if range_header and range_header.startswith("bytes="):
            spec = range_header[len("bytes=") :].strip()
            first, _, last = spec.partition("-")
            begin = int(first) if first else None
            stop = int(last) if last else None
            if begin is not None and (begin < size):
                start = begin
                end = min(stop if stop is not None else size - 1, size - 1)
                partial = True

        with open(path, "rb") as handle:
            handle.seek(start)
            chunk = handle.read(end - start + 1)

        self.send_response(206 if partial else 200)
        self.send_header("Content-Type", ctype)
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(len(chunk)))
        if partial:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.end_headers()
        self.wfile.write(chunk)


def generate_mp4(dest):
    if shutil.which("ffmpeg") is None or not WAV.exists():
        return None
    cmd = [
        "ffmpeg",
        "-y",
        "-f",
        "lavfi",
        "-i",
        "color=c=0x1d2b3a:s=320x240:r=15:d=5",
        "-i",
        str(WAV),
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-shortest",
        "-movflags",
        "+faststart",
        str(dest),
    ]
    try:
        proc = subprocess.run(cmd, check=False, capture_output=True, timeout=90)
    except subprocess.TimeoutExpired:
        return None
    if proc.returncode != 0 or not dest.exists() or dest.stat().st_size == 0:
        return None
    return dest


def measure_rss():
    root = psutil.Process(os.getpid())
    children = []
    for child in root.children(recursive=True):
        try:
            children.append({"pid": child.pid, "name": child.name(), "rss": child.memory_info().rss})
        except psutil.NoSuchProcess:
            continue
    total = sum(child["rss"] for child in children)
    self_rss = root.memory_info().rss
    return {"self": self_rss, "children": children, "childrenTotal": total, "total": self_rss + total}


def poll_probe(window, deadline):
    while time.monotonic() < deadline:
        try:
            result = window.evaluate_js("window.__probeResult")
        except Exception:  # noqa: BLE001 - the window may be closing; keep polling
            result = None
        if result:
            return result
        time.sleep(0.5)
    return None


def run_probe(window, out_path):
    try:
        window.events.loaded.wait(15)
        probe = poll_probe(window, time.monotonic() + POLL_S)
        payload = {
            "probe": probe,
            "mp4Generated": bool(FILES.get("/media/bench.mp4")),
            "rss": measure_rss(),
        }
    except Exception as exc:  # noqa: BLE001 - record any probe failure in the JSON
        payload = {"error": f"{type(exc).__name__}: {exc}", "mp4Generated": False}
    try:
        text = json.dumps(payload, indent=2)
    except TypeError:
        text = json.dumps(payload, indent=2, default=lambda o: f"<unserializable:{type(o).__name__}>")
    Path(out_path).write_text(text, encoding="utf-8")
    window.destroy()


def on_watchdog():
    window = STATE.get("window")
    if window is not None:
        try:
            window.destroy()
        except Exception as exc:  # noqa: BLE001 - best effort before the force exit
            print(f"[watchdog] destroy failed: {exc}", file=sys.stderr)
    print(f"[watchdog] {WATCHDOG_S}s elapsed, forcing exit", file=sys.stderr)
    os._exit(2)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", required=True, help="JSON output path (kept out of git)")
    args = parser.parse_args()

    watchdog = threading.Timer(WATCHDOG_S, on_watchdog)
    watchdog.daemon = True
    watchdog.start()

    tmp = tempfile.mkdtemp(prefix="desktop_probe_")
    mp4 = generate_mp4(Path(tmp) / "bench.mp4")
    if mp4 is not None:
        FILES["/media/bench.mp4"] = str(mp4)
    FILES["/assets/bench.wav"] = str(WAV)

    global PAGE
    PAGE = PAGE_TEMPLATE.substitute(
        video='<video id="vid" src="/media/bench.mp4" preload="auto"></video>' if mp4 else "",
        video_probe='await probePlayback(document.getElementById("vid"));' if mp4 else "null;",
    )

    server = ThreadingHTTPServer(("127.0.0.1", 0), ProbeHandler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{server.server_address[1]}/"

    window = webview.create_window("desktop probe", url=base, width=980, height=720)
    STATE["window"] = window
    threading.Thread(target=run_probe, args=(window, args.out), daemon=True).start()

    try:
        webview.start(private_mode=False, storage_path=tmp)
    finally:
        watchdog.cancel()
        server.shutdown()
        server.server_close()
        shutil.rmtree(tmp, ignore_errors=True)
    sys.exit(0)


if __name__ == "__main__":
    main()
