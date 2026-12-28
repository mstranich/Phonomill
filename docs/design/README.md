# Phonomill design

## Delivery order

Numbers indicate delivery order. Arrows show direct dependencies. Green marks completed cards. The dotted arrow leads to a parallel research track that does not block delivery.

![Dependencies across eighteen specs](roadmap.svg)

[PlantUML source](roadmap.puml) · [LeanSpec board](../../specs/README.md)

Start the HTTP server manually from 001. After 003, [004](../../specs/004-python-backend/README.md) migrates the backend to Python. [005](../../specs/005-modelos-memoria/README.md) adds runtime controls to the WebUI. [006](../../specs/006-frontend-design/README.md) defines the UX with Impeccable and the Angular architecture. [007](../../specs/007-angular-webui/README.md) migrates the WebUI using Signals, RxJS and CDK. [008](../../specs/008-desktop/README.md) evaluates pywebview first for native file access in the desktop app.

Browser and desktop builds share Angular components and services. [009](../../specs/009-model-settings/README.md) adds persistent TOML settings and model management. The service and tray arrive in 015 and 016. [010](../../specs/010-file-access/README.md) and [011](../../specs/011-projects/README.md) add authorized folders and JSON projects before batch processing. Speaker diarization, online sources and subtitle editing follow in 012, 017 and 018. [Boundary research](../research/boundaries.md) uses the frozen 003 baseline.

## Angular client design · 006

[Design system](../../DESIGN.md) · [Prototype](prototype/index.html) · [Workflow review, component map and build targets](frontend.md) · [PlantUML](frontend.puml)

![Angular client and platform adapters](frontend.svg)

[User flow](user-flow.puml)

![From Home to a saved project](user-flow.svg)

## Python backend · 004 and 005

![Server components and local runtimes](backend.svg)

[PlantUML source](backend.puml) · [CPU checks](../research/migration.md)

The UI schedules file chunks around playback. The HTTP endpoint handles a whole file. Both paths share the decoder and aligner. The server reserves one worker profile for each complete file or dictation session. Compatible jobs share it and serialize ONNX calls. A profile change stops the previous process first. Manual and idle unloading release the worker while the WebUI stays connected. Translation runs in a separate, serialized Wasmtime store in the server process.

## Historical comparison · 003

![Three transcription architectures](spike.svg)

[Spike 003](../../specs/003-backend-python/README.md) · [PlantUML source](spike.puml)

Spike 003 selected B as the baseline for both public endpoints. Python handles segmentation and retries. The WebUI can still schedule chunks around playback. Card 004 retained the cut policy and replaced the Node worker with Python alignment and translation bindings. [CPU measurements and limitations](../research/backend.md).

## API contracts

![Local file processing and dictation](flujos.svg)

[PlantUML source](flujos.puml) · [CPU experiments](../research/README.md)

| Input | Initial contract | Output |
|---|---|---|
| File (001, implemented) | Multipart with file, model, optional language and response_format | JSON with text by default, plain text, SRT, VTT or verbose JSON |
| Dictation (002, implemented) | Custom WebSocket with 16 kHz mono PCM | Revisable partials and ordered final results |

The nano alias selects Cohere Nano Q4 on CPU. See the [file API](../../README.md#whisper-compatible-file-transcription). The WebUI uses the [public WebSocket](../../README.md#continuous-dictation) for live sessions and scheduled file chunks. The legacy /api/speech route remains available.

## Regenerate the diagrams

~~~powershell
Get-ChildItem docs/design/*.puml | ForEach-Object { plantuml -charset UTF-8 -nometadata -tsvg $_.FullName }
~~~
