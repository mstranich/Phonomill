---
status: archived
created: 2026-12-26
priority: high
depends_on:
- '001'
- '002'
- '015'
created_at: 2026-12-27T02:05:34Z
updated_at: 2026-12-28T15:46:00Z
---

# Add an OpenAI Realtime-compatible transcription endpoint

Let clients written for OpenAI Realtime transcription send live audio to Phonomill and show text while the user speaks. Add `WS /v1/realtime` over the existing engine. The [current WebSocket](../002-dictado-streaming/README.md) uses a custom protocol and stays unchanged.

## Acceptance criteria

- [x] The OpenAI Python SDK connects to `/v1/realtime?intent=transcription`, configures a session, streams audio and receives deltas and the completed transcript with only its base URL, key and model changed.
- [x] The server sends `session.created` on connection and answers `session.update` with `session.updated`, containing the effective configuration. It accepts `session.type="transcription"` only.
- [x] Models use the same names as the file API, including `whisper-1` for the model selected in Settings. `language` accepts the same codes. `prompt` is accepted and ignored.
- [x] Audio arrives as base64 PCM16 little endian, mono, at 24 kHz by default. A declared rate of 16 kHz is accepted as an extension. Resampling keeps its state between messages, so results do not depend on how the client splits the audio.
- [x] `turn_detection: null` waits for `input_audio_buffer.commit`. `server_vad`, the default, commits at pauses and reports speech start and stop. Both modes support several turns per connection, and `input_audio_buffer.clear` discards uncommitted audio.
- [x] Every turn has a unique `item_id`, shared by its `committed`, `delta` and `completed` or `failed` events. Clients can append deltas in order, and sent text is never repeated or withdrawn by a later delta. `completed` carries the authoritative transcript.
- [x] Invalid JSON, audio, order or options produce an `error` event with the client's `event_id` when supplied, and the session remains usable. A failed turn produces `failed` and does not affect the next one.
- [x] Access follows the existing API switch, network scope and origin checks. Message size, buffered audio and queued work are bounded. Disconnecting releases the worker reservation.
- [x] Tests cover the SDK against a real local server, both turn modes, message splitting, both sample rates, revised partials, errors and disconnection. Record time to first delta and from end of speech to `completed`, on CPU and CUDA.
- [x] Document the supported subset, a microphone example and the differences from OpenAI. Existing file API and WebSocket tests still pass.

## Protocol

| Direction | Events |
|---|---|
| Client â†’ server | `session.update`, `input_audio_buffer.append`, `input_audio_buffer.commit`, `input_audio_buffer.clear` |
| Server â†’ client | `session.created`, `session.updated`, `input_audio_buffer.speech_started`, `.speech_stopped`, `.committed`, `.cleared`, `error` |
| Server â†’ client | `conversation.item.input_audio_transcription.delta`, `.completed`, `.failed` |

~~~json
{
  "type": "session.update",
  "session": {
    "type": "transcription",
    "audio": {
      "input": {
        "format": {"type": "audio/pcm", "rate": 24000},
        "transcription": {"model": "nano", "language": "en"},
        "turn_detection": null
      }
    }
  }
}
~~~

## Design

**Adapter.** Put the protocol in its own module. Reuse `Turns`, `recognize` and the runtime reservation from [streaming.py](../../phonomill/streaming.py) and [transcriptions.py](../../phonomill/transcriptions.py). Extract shared code only where both protocols need it.

**Deltas.** Phonomill transcribes the open turn again as it grows, and a new partial may change earlier words. Realtime clients append deltas. Emit only the words on which two consecutive partials agree, and never go back. Text therefore appears slightly later than in the custom WebSocket. If the final result contradicts text already sent, `completed` corrects it and no further delta is emitted.

**Turns.** In manual mode one commit produces one item, even when its audio needs several recognition windows. In `server_vad` mode a forced cut during long speech closes the item. The current detector uses fixed thresholds. Either apply `silence_duration_ms`, `prefix_padding_ms` and `threshold`, or report the effective values in `session.updated`. Never claim an ignored value was applied. Reject `semantic_vad`.

**Configuration changes.** The model and audio format can change only while no audio is buffered or being processed. A language change applies from the next turn.

**Device.** The protocol has no device field. Use the device selected in Settings. This differs from the file API, which always runs on CPU.

## Plan

- [x] Capture the SDK's actual connection and event sequence as test fixtures.
- [x] Add session handling, audio conversion and manual turns with `completed`.
- [x] Add stable deltas and `server_vad`.
- [x] Add limits, errors and disconnection tests.
- [x] Measure latency, write the microphone example and update the documentation.

## Out of scope

Conversation sessions, model responses, speech synthesis, translation, WebRTC, ephemeral client secrets, API key validation, G.711, noise reduction, log probabilities, speaker labels and word timestamps. The vLLM variant of `/v1/realtime` uses different events and a flat `session.update`. It is not covered.

## References

- [OpenAI Realtime transcription guide](https://developers.openai.com/api/docs/guides/realtime-transcription)
- [vLLM speech to text](https://docs.vllm.ai/en/latest/serving/online_serving/speech_to_text/)

[Design](../../docs/design/README.md) Â· [Research](../../docs/research/README.md)
