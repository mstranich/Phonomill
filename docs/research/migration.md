# Python backend verification · 004

[Architecture](../design/backend.svg) · [Acceptance criteria](../../specs/004-python-backend/README.md) · [Previous comparison](backend.md)

The HTTP, WebSocket and legacy routes use the same Python speech engine. The previous worker, alignment tokenizer and translation bridge are available in Git at `7452156`. Server startup, inference, word timing and translation run without Node. Browser JavaScript still owns local capture, playback priority, interaction and rendering.

## Reproduce on CPU

Run from the checkout root on Windows with uv, FFmpeg supporting fd input, curl and Chrome. Install the dependencies and model packages once. The last two directions enable the Spanish → English → French pivot test.

~~~powershell
uv sync --locked
uv run --locked phonomill models install q4 large-q4 voice rt en-es es-en en-fr
$env:CUDA_VISIBLE_DEVICES = '-1'
uv run --offline --locked python -X utf8 -m pytest -q tests
uv run --offline --locked python -X utf8 -m docs.research.standalone
~~~

[Standalone check](standalone.py) creates a temporary environment from the lock without development packages, removes Node from the server PATH and starts the installed CLI on an ephemeral loopback port. The server uses local assets from this checkout. The client harness runs separately. Playwright uses its own bundled driver outside the server process tree. Chrome blocks external page requests and uses recorded microphone input.

### Windows CPU observations

One run on December 16, 2026. Times are wall-clock seconds. The process monitor sampled summed working sets every 50 ms. Shared pages may count more than once.

| Measurement | Result |
|---|---:|
| Process launch through the first successful usage request | 3.44 s |
| Nano SRT on the bundled 25.68 s WAV, including initial load | 7.23 s |
| Three warm SRT requests | 3.26 / 4.06 / 3.97 s |
| First nonempty partial, six seconds of paced input including leading silence | 2.02 s |
| Final latency after the last scheduled audio packet | 0.84 s |
| Peak through API checks including translation | 1,499 MiB |
| Peak including the WebUI switch to Transcribe 2.0 | 1,928 MiB |

Observed server executables were phonomill.exe, python.exe and ffmpeg.exe. The [browser test](../../tests/browser.py) exercised both CPU speech models, configuration, storage, benchmark, playback, word selection, speaker assignment, Spanish translation, timeline, JSON and SRT downloads and microphone simulation. GPU, physical microphone and tab capture were outside this run.

## Historical parity

Only the following comparison requires Node and the historical Git objects. [The parity script](parity.py) extracts the old worker into a temporary directory. It never runs inside the installed server.

~~~powershell
uv run --offline --locked python -X utf8 -m docs.research.parity
~~~

The original worker and Python agreed on the targets, CTC labels, repeated labels, word positions and alignment errors for all 14 language settings. Each comparison used the same decoder tokens and alignment tensors. A six-second English clip with forced language settings tests implementation parity. It does not measure recognition accuracy in 14 languages. Separate fixtures exercise decimals, Unicode, Chinese and Japanese byte grouping, ties, doubled frames and infeasible boundaries.

Direct English → Spanish and pivot Spanish → French translations matched the historical strings, including blank positions. [Lifecycle tests](../../tests/test_python_backend.py) install from local copies through the catalog in a temporary directory, remove a loaded package, check the missing-package response and reinstall.

## Runtime constraints

The Python host uses Wasmtime and the catalog-pinned Bergamot 0.4.9 WebAssembly binary. It verifies the binary digest before resolving Embind registrations. A runtime upgrade requires checking its host imports, memory layout, method signatures and translation parity again. Translation requests share a serialized store. Removing translation packages or a failed runtime call discards the store. The next request loads it again.

The original file and live cut policies are unchanged. [Additional context](boundaries.md) remains a separate experiment.
