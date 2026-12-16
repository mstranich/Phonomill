# Earforge design

## Delivery order

Numbers indicate delivery order. Arrows show direct dependencies. Green highlights the first two releases. The first adds an HTTP API in Python and keeps the WebUI unchanged.

![Dependencies across eleven specs](roadmap.svg)

[PlantUML source](roadmap.puml) · [LeanSpec board](../../specs/README.md)

Start the HTTP server manually from 001. Model management follows in 004. The background service and system tray arrive in 010 and 011.

## Open backend decision

![Three transcription architectures](spike.svg)

[Spike 003](../../specs/003-backend-python/README.md) · [PlantUML source](spike.puml)

The spike follows the HTTP and WebSocket releases. It uses 35-second windows as the baseline. The client submits the entire file.

## Proposed contracts

![Local file processing and dictation](flujos.svg)

[PlantUML source](flujos.puml) · [CPU experiments](../research/README.md)

| Input | Initial contract | Output |
|---|---|---|
| File | Multipart with file, model=whisper-1, optional language and response_format | JSON with text by default, or SRT |
| Dictation | Custom WebSocket with 16 kHz mono PCM | Revisable partials and ordered final results |

The proposed whisper-1 alias selects Cohere. The current /api/speech WebSocket handles one chunk per connection. Spec 002 adds a continuous audio session.

## Regenerate the diagrams

~~~powershell
Get-ChildItem docs/design/*.puml | ForEach-Object { plantuml -charset UTF-8 -nometadata -tsvg $_.FullName }
~~~
