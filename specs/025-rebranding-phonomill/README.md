---
status: archived
created: 2026-12-28
priority: high
depends_on: []
created_at: 2026-12-28T14:45:00Z
updated_at: 2026-12-28T15:46:00Z
---

# Rebrand Earforge to Phonomill

Rename the project from **Earforge** to **Phonomill** to avoid naming collisions with the original Earshot Space and existing Earforge names, and to better reflect the expanded bidirectional speech scope (STT, translation, subtitling, and planned realtime TTS).

## Acceptance criteria

- [x] Rename Python package, CLI script, assets, Scoop manifests, and PyInstaller spec from `earforge` to `phonomill`.
- [x] Replace `Earforge` / `earforge` / `EARFORGE` references across backend, frontend, legacy JS, examples, packaging, tests, CI, and documentation (preserving upstream **Earshot** credits).
- [x] Generate a new `phonomill.svg` and multi-size `phonomill.ico` icon matching the Phonomill identity and update the frontend favicon.
- [x] Capture Desktop UI screenshots (Home, Editor, Batch, API, Settings) into `docs/user-guide/assets/screenshots/`.
- [x] Write a multi-page English user manual in `docs/user-guide/`.
- [x] Add Zensical documentation site configuration (`zensical.toml`, `docs-site/build.py`, `docs-site/assets/phonomill.css`, `.github/workflows/docs.yml`) modeled on Coquena.
- [x] Angular frontend build and Zensical strict build pass; pytest runs with no rebranding/import regressions (163 passed; 17 pre-existing failures documented).

## Out of scope (next phase)

- Mapping the new Git remote and pushing commits (waiting for repository URL).
- Adjusting the release pipeline and Scoop bucket repository URLs to match the new Git repository.

[Design](../../docs/design/README.md) Â· [User guide](../../docs/user-guide/README.md)
