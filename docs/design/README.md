# Earforge design

## Delivery order

Numbers indicate delivery order. Arrows show direct dependencies. Green highlights the first two releases. The first adds an HTTP API in Python and keeps the WebUI unchanged.

![Dependencies across eleven specs](roadmap.svg)

[PlantUML source](roadmap.puml) · [LeanSpec board](../../specs/README.md)

Start the HTTP server manually from 001. Model management follows in 004. The background service and system tray arrive in 010 and 011.

## Transcription backend decision

![Three transcription architectures](spike.svg)

[Spike 003](../../specs/003-backend-python/README.md) · [PlantUML source](spike.puml)

Keep B for both public endpoints. Python handles segmentation and retries. The WebUI can still schedule chunks around playback. Node supplies word alignment and translation. [CPU measurements and limitations](../research/backend.md).

## API contracts

![Local file processing and dictation](flujos.svg)

[PlantUML source](flujos.puml) · [CPU experiments](../research/README.md)

| Input | Initial contract | Output |
|---|---|---|
| File (001, implemented) | Multipart with file, model=nano, optional language and response_format | JSON with text by default, or SRT |
| Dictation (002, implemented) | Custom WebSocket with 16 kHz mono PCM | Revisable partials and ordered final results |

The nano alias selects Cohere Nano Q4 on CPU. See the [file API](../../README.md#whisper-compatible-file-transcription). The WebUI uses the [public WebSocket](../../README.md#continuous-dictation) for live sessions and scheduled file chunks. The legacy /api/speech route remains available.

## Regenerate the diagrams

~~~powershell
Get-ChildItem docs/design/*.puml | ForEach-Object { plantuml -charset UTF-8 -nometadata -tsvg $_.FullName }
~~~
