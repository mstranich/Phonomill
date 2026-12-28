# Projects · 011

[Card](../../specs/011-projects/README.md) · [Frontend](frontend.md) · `phonomill/projects.py`

The JSON project is the source of truth for a transcript; SRT is an output.

## Schema (version 1)

File: `<media name>.phonomill.json` beside the media, or an Phonomill folder in the
per-user data directory when the media folder is unknown or read-only.

| Field | Type | Notes |
|---|---|---|
| version | int | 1; unknown versions are rejected without touching the file |
| media.name | string | media file name |
| media.fingerprint | string | content fingerprint, see below |
| media.size | int | bytes |
| duration | number | seconds |
| model | string | catalog key of the model that started the file |
| models | list, optional | speech model releases used: `id`, `key`, `repo`, `revision` ([card 020](../../specs/020-model-provenance/README.md)) |
| language | string | transcription choice |
| words | list | `text`, `start`, `end`, `speaker` (non-negative int), optional `model` index into `models` |
| speakers | list of string | ordered names |
| completed | list | `{start, end}` finished transcription blocks, optional `model` index into `models` |
| complete | bool | whole-document flag |
| cues | list, optional | edited subtitle cues: `id`, `start`, `end`, `lines`, `from`, `to`, `speaker`; `from`/`to` index `words`, absent when only derived cues are used |
| savedAt | int | epoch ms of the last edit |
| revision | int | optimistic concurrency counter |

## Model identity

A model `id` is the first 16 hex digits of the SHA-256 of `repo@revision`, a newline,
then `name:sha256` for each file of the release, sorted by name. The catalog pins
repository, revision and hashes, so the same release always yields the same id
and a new release a different one. `GET /api/models` and the `ready` event of the
transcription WebSocket report it. Projects saved before this field have no
`models`; their `model` key stands for every block. A running transcription is
saved with `complete: false` until its last block arrives.

## Fingerprint

`size` as a little-endian double, then the first MB and the last MB of the file,
SHA-256, first 12 bytes as hex. This matches `SessionStore.fingerprint` in the
Angular client; the shared test vector proves both implementations agree.

## Naming and placement

- Default: `<stem>.phonomill.json` beside the media.
- If another media file shares the stem, or the stem project already belongs to
  different media (fingerprint mismatch), use `<media file name>.phonomill.json`
  so one file never steals the other's project.
- If the folder is not writable, fall back to the per-user data directory; a name
  clash there is disambiguated by a hash of the media folder.

## HTTP

- `GET /api/media/{ref}/project` — same-origin checks of the media route; 404 when absent.
- `PUT /api/media/{ref}/project` — `X-Phonomill: 1` required, body limited to 16 MiB,
  `revision` must match the stored revision else 409. Writes are atomic
  (temporary file in the same folder, flush, `os.replace`).

## Client

Documents opened by reference load the project on open and autosave words,
speakers and completed blocks (debounced), flushing on document switch. The
editor shows saved / saving / error / conflict; on conflict local edits are kept
and Reload or Overwrite is offered. Without a reference the IndexedDB behaviour
is unchanged. SRT export uses the existing native save dialog.