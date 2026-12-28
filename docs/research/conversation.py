"""Run the combined WAV through the real file picker and JSON exporter."""

import json
import socket
import threading
import wave
from collections import Counter
from time import sleep

import uvicorn
from playwright.sync_api import sync_playwright

from phonomill import app

from .cpu import configure, root, save
from .voices import RATE, mix


def correct(page, before):
    page.set_default_timeout(8000)
    words = page.locator("#tview .tv-w")
    assert words.count() == len(before), words.count()
    words.nth(14).click()
    words.nth(23).click(modifiers=["Shift"])
    page.click(".who-ask [data-new]")
    page.wait_for_function("document.querySelector('#tview').innerText.includes('Speaker 3')")
    with page.expect_download() as d:
        page.click("#json")
    data = json.loads(d.value.path().read_bytes().decode("utf-8-sig"))
    after = [w for s in data["segments"] for w in s["words"]]
    changed = [
        i for i, (a, b) in enumerate(zip(before, after, strict=True)) if a["speaker"] != b["speaker"]
    ]
    print("Changed", changed, data["speakers"], flush=True)
    assert changed == list(range(14, 24))
    assert all(w["speaker"] == 2 for w in after[14:24])


def test_file(browser, base, key, path):
    page = browser.new_page()
    page.set_default_timeout(120000)
    page.route("**/*", lambda r: r.continue_() if r.request.url.startswith(base + "/") else r.abort())
    page.goto(f"{base}/?device=cpu&model={key}&speakers=1")
    page.click("#engineBtn")
    page.click("#engineApply")
    page.wait_for_function("document.querySelector('#modelStatus').textContent.includes('ready')")
    print(page.inner_text("#modelStatus"), flush=True)
    assert app.runtime.profile[:2] == (key, False)
    page.click("input[value=media] + span")
    page.click("input[value=ahead] + span")
    page.check("#spk")
    page.locator("#file").set_input_files(path)
    page.wait_for_function("document.querySelector('#status').textContent.includes('Done')")
    for _ in range(30):
        with page.expect_download() as d:
            page.click("#json")
        data = json.loads(d.value.path().read_bytes().decode("utf-8-sig"))
        words = [w for s in data["segments"] for w in s["words"]]
        if words and all(w.get("speaker") is not None for w in words):
            if key == "q4":
                correct(page, words)
            page.context.close()
            return data, words
        page.wait_for_timeout(500)
    raise AssertionError("Missing labels")


def run():
    path = root / "conversation.wav"
    a, ref = mix(range(6))
    with wave.open(str(path), "wb") as f:
        f.setparams((1, 2, RATE, 0, "NONE", "not compressed"))
        f.writeframes((a.clip(-1, 0.99996) * 32768).round().astype("<i2").tobytes())
    with socket.socket() as sock, configure(4), sync_playwright() as pw:
        sock.bind(("127.0.0.1", 0))
        base = f"http://127.0.0.1:{sock.getsockname()[1]}"
        server = uvicorn.Server(uvicorn.Config(app.app, log_level="error", ws_max_size=3000000))
        thread = threading.Thread(target=server.run, kwargs={"sockets": [sock]}, daemon=True)
        thread.start()
        try:
            while not server.started:
                assert thread.is_alive()
                sleep(0.05)
            browser = pw.chromium.launch(channel="chrome", args=["--disable-gpu"])
            for key in ["q4", "large-q4"]:
                data, words = test_file(browser, base, key, path)
                counts = [Counter() for _ in ref]
                for w in words:
                    t = (w["start"] + w["end"]) / 2
                    i = min(
                        range(len(ref)), key=lambda i: max(0, ref[i]["start"] - t, t - ref[i]["end"])
                    )
                    counts[i][w["speaker"]] += 1
                print(key, counts, data.get("speakers"), data["text"], flush=True)
                save("conversation-" + key, {"reference": ref, "labelsPerTurn": counts, "export": data})
        finally:
            server.should_exit = True
            thread.join(10)


if __name__ == "__main__":
    run()
