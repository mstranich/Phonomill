"""Run against an isolated local test server with a fresh Chrome profile."""

import os
from pathlib import Path

from playwright.sync_api import sync_playwright

BASE = os.environ.get("EARFORGE_TEST_URL", "http://127.0.0.1:8765")
ROOT = Path(__file__).resolve().parents[1]


def run():
    with sync_playwright() as pw:
        browser = pw.chromium.launch(
            channel="chrome", args=["--disable-gpu", "--autoplay-policy=no-user-gesture-required"]
        )
        page = browser.new_page(viewport={"width": 1360, "height": 890})
        errors, calls = [], []
        sockets = []
        page.on("websocket", lambda ws: sockets.append(ws.url))
        page.on("pageerror", lambda err: errors.append(str(err)))
        page.on("response", lambda r: calls.append((r.url, r.status)))

        def offline(route):
            if route.request.url.startswith(BASE + "/"):
                route.continue_()
            else:
                errors.append(route.request.url)
                route.abort()

        page.route("**/*", offline)
        page.set_default_timeout(60000)
        page.goto(BASE + "/?device=cpu&speakers=1")

        def ready():
            page.wait_for_function(
                "document.querySelector('#modelStatus').textContent.includes('ready')"
            )
            print(page.inner_text("#modelStatus"), flush=True)

        ready()
        page.click("#measureBtn")
        page.click("#benchRun")
        page.wait_for_selector("#benchTable:not([hidden])")
        print("Benchmark:", page.inner_text("#benchTable"), flush=True)
        page.click("#measureBtn")
        page.click("#storeBtn")
        page.wait_for_selector("#store[open] .store-group")
        page.click("#storeClose")
        page.click("#engineBtn")
        page.wait_for_selector("#engine[open]")
        assert page.locator("#fsModel input").count() == 2
        if os.getenv("EARFORGE_SHOTS"):
            page.screenshot(path="models/modal.png")
        with page.expect_navigation():
            page.click("#engineApply")
        ready()
        page.click("input[value=media] + span")
        page.click("input[value=ahead] + span")
        page.locator("#file").set_input_files(ROOT / "assets/bench.wav")
        page.wait_for_function("document.querySelector('#status').textContent.includes('Done')")
        assert "blogs" in page.inner_text("#tview")
        assert any("/api/voice" in url and status == 200 for url, status in calls)
        for button in ["#srt", "#json"]:
            with page.expect_download() as download:
                page.click(button)
            assert "blogs" in download.value.path().read_text(encoding="utf8")
        page.locator("#player").evaluate("(el) => el.muted = true")
        page.click("#play")
        page.wait_for_function("document.querySelector('#player').currentTime > 0.1")
        page.click("#play")
        words = page.locator("#tview .tv-w")
        words.nth(0).click()
        words.nth(2).click(modifiers=["Shift"])
        page.click(".who-ask [data-new]")
        page.wait_for_selector("#tview .spk")
        page.select_option("#trTo", "es")
        page.wait_for_selector("#tview .tv-tr")
        assert "blogs" in page.locator(".tv-tr").first.inner_text().lower()
        print("Spanish:", page.locator(".tv-tr").first.inner_text()[:90], flush=True)
        if os.getenv("EARFORGE_SHOTS"):
            page.screenshot(path="models/ui.png")
        page.click("input[value=timeline] + span")
        page.wait_for_selector(".tv-strip")
        page.click("input[value=script] + span")
        assert sockets and all(url.endswith("/v1/audio/transcriptions") for url in sockets)
        sockets.clear()
        page.evaluate("fakeMic('/assets/bench.wav')")
        page.click("input[value=mic] + span")
        page.click("#start")
        page.wait_for_function(
            "document.querySelector('#tview').innerText.includes('blogs') && document.querySelector('#status').textContent.includes('Listening')"
        )
        print("Live:", page.inner_text("#tview")[:90], flush=True)
        page.click("#start")
        page.wait_for_function("document.querySelector('#status').textContent.includes('Recorded')")
        assert len(sockets) == 1 and sockets[0].endswith("/v1/audio/transcriptions")
        page.click("#engineBtn")
        page.check("input[name=model][value=large-q4]")
        page.check("input[name=device][value=cpu]")
        with page.expect_navigation():
            page.click("#engineApply")
        ready()
        assert "CPU" in page.inner_text("#modelStatus") and "large-q4" in page.url
        assert not [x for x in calls if x[1] >= 400 or "manifest.json" in x[0]], calls
        assert not errors, errors
        print("PASS", flush=True)
        browser.close()


if __name__ == "__main__":
    run()
