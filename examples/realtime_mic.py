"""Stream live PCM16 audio from a microphone or WAV file to Phonomill WS /v1/realtime."""

from __future__ import annotations

import argparse
import asyncio
import base64
import wave
from pathlib import Path

from openai import AsyncOpenAI


async def stream_wav(url: str, path: Path, model: str, language: str | None) -> None:
    client = AsyncOpenAI(api_key="local", base_url=url, websocket_base_url=url)
    async with client.realtime.connect(extra_query={"intent": "transcription"}) as conn:
        await conn.recv()  # session.created
        await conn.send(
            {
                "type": "session.update",
                "session": {
                    "type": "transcription",
                    "audio": {
                        "input": {
                            "format": {"type": "audio/pcm", "rate": 16000},
                            "transcription": {"model": model, "language": language},
                            "turn_detection": None,
                        }
                    },
                },
            }
        )
        await conn.recv()  # session.updated

        with wave.open(str(path), "rb") as wf:
            if (wf.getnchannels(), wf.getframerate(), wf.getsampwidth()) != (1, 16000, 2):
                raise ValueError("Expected mono 16 kHz PCM16 WAV.")
            while chunk := wf.readframes(1600):
                await conn.send(
                    {
                        "type": "input_audio_buffer.append",
                        "audio": base64.b64encode(chunk).decode("ascii"),
                    }
                )
        await conn.send({"type": "input_audio_buffer.commit"})
        while True:
            event = await conn.recv()
            if event.type == "conversation.item.input_audio_transcription.delta":
                print(event.delta, end="", flush=True)
            elif event.type == "conversation.item.input_audio_transcription.completed":
                print(f"\n[completed] {event.transcript}")
                return
            elif event.type == "conversation.item.input_audio_transcription.failed":
                raise RuntimeError(event.error.message)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("path", type=Path, nargs="?", default=Path("assets/bench.wav"))
    parser.add_argument("--url", default="ws://127.0.0.1:8232/v1")
    parser.add_argument("--model", default="whisper-1")
    parser.add_argument("--language", default=None)
    args = parser.parse_args()
    asyncio.run(stream_wav(args.url, args.path, args.model, args.language))
