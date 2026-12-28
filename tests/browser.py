"""Run against an isolated local test server with a fresh Chrome profile."""

import os
from pathlib import Path

from playwright.sync_api import sync_playwright

BASE = os.environ.get("PHONOMILL_TEST_URL", "http://127.0.0.1:8765")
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
        page.goto(BASE + "/legacy/?device=cpu&speakers=1")

        def ready():
            page.wait_for_function(
                "document.querySelector('#modelStatus').textContent.includes('ready')"
            )
            print(page.inner_text("#modelStatus"), flush=True)

        page.click("#engineBtn")
        page.check("input[name=device][value=cpu]")
        page.fill("#idleSeconds", "120")
        page.click("#engineApply")
        ready()
        assert "RAM" in page.inner_text("#modelStatus")
        page.reload()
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
        if os.getenv("PHONOMILL_SHOTS"):
            page.screenshot(path="models/modal.png")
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
        if os.getenv("PHONOMILL_SHOTS"):
            page.screenshot(path="models/ui.png")
        page.click("#unloadBtn")
        page.wait_for_function("document.querySelector('#modelStatus').textContent.includes('unloaded')")
        assert "blogs" in page.inner_text("#tview")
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
        # Exercise two scheduled blocks on one socket, including an unload
        # requested after the first final result.
        sockets.clear()
        result = page.evaluate("""async () => {
            const pcm = new Float32Array(40*16000).fill(0.1);
            const states = [];
            await app.asr.transcribe(pcm, {language:"en", onSegment:async () => {
                const response = await fetch("/api/unload", {method:"POST",headers:{"X-Phonomill":"1"}});
                states.push(await response.json());
            }});
            return states;
        }""")
        assert len(sockets) == 1 and len(result) == 2
        assert result[0]["unloading"] and result[0]["pid"] == result[1]["pid"]
        page.wait_for_function("document.querySelector('#modelStatus').textContent.includes('unloaded')")
        page.click("#engineBtn")
        page.check("input[name=model][value=large-q4]")
        page.check("input[name=device][value=cpu]")
        page.click("#engineApply")
        page.wait_for_function(
            "document.querySelector('#modelStatus').textContent.includes('2B) is ready')"
        )
        ready()
        assert "CPU" in page.inner_text("#modelStatus")
        assert page.evaluate("app.asr.options.model") == "large-q4"
        assert "Recorded" in page.inner_text("#status")
        page.click("#engineBtn")
        page.click("#engineUnload")
        page.wait_for_function(
            "document.querySelector('#engineStatus').textContent.includes('unloaded')"
        )
        page.reload()
        page.wait_for_function("document.querySelector('#modelStatus').textContent.includes('unloaded')")
        page.click("#engineBtn")
        assert page.is_checked("input[name=model][value=large-q4]")
        assert page.input_value("#idleSeconds") == "120"
        assert not [x for x in calls if x[1] >= 400 or "manifest.json" in x[0]], calls
        assert not errors, errors
        print("PASS", flush=True)
        browser.close()


if __name__ == "__main__":
    run()
