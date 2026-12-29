"""Generate bucket/phonomill-openvino.json from pinned PyPI wheels."""

from __future__ import annotations

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

OPENVINO_VERSION = "2026.5.1"
WHEELS = (
    (
        "openvino-2026.5.1-23908-cp312-cp312-win_amd64.whl",
        "https://files.pythonhosted.org/packages/ae/4f/8f8da7581d2e96dff8f372cc5fc452799a407789e7a0922abf4e702a2896/openvino-2026.5.1-23908-cp312-cp312-win_amd64.whl",
        "sha256:4820625a8b4e1070738ada559b0007200e6942fd73694102cef897397a1aa969",
    ),
    (
        "openvino_telemetry-2026.5.1-py3-none-any.whl",
        "https://files.pythonhosted.org/packages/ce/1b/9d0d1df4de2a1980a79568a7f2609a75c905112b6af3bd184ae5e548696e/openvino_telemetry-2026.5.1-py3-none-any.whl",
        "sha256:84f5bebf40a70fd442c78fdd7b2c62087cee05594610c538c85917819a6a65cf",
    ),
    (
        "packaging-26.4-py3-none-any.whl",
        "https://files.pythonhosted.org/packages/ba/7b/5504f91c9c2733f693d7759e50ede5d27119d4da7e5836c46d3b5ff81d56/packaging-26.4-py3-none-any.whl",
        "sha256:81383611a09c1bc0b08b76e0fd5829d7c6824c65b27a6aee339da133f4233ea2",
    ),
)


def main() -> None:
    manifest = {
        "version": OPENVINO_VERSION,
        "description": "Optional Intel iGPU (OpenVINO) runtime for Phonomill Supertonic 3 TTS",
        "homepage": "https://github.com/mstranich/Phonomill",
        "license": "Apache-2.0",
        "notes": [
            "Installed alongside Phonomill for optional Intel iGPU TTS acceleration (Supertonic 3).",
            "Recommended mainly for laptops with Intel Arc/Xe iGPUs; high-core desktop CPUs are typically faster on CPU.",
            f"Pinned wheels: openvino={OPENVINO_VERSION}, openvino-telemetry={OPENVINO_VERSION}, packaging=26.4",
        ],
        "architecture": {
            "64bit": {
                "url": [f"{url}#/{name}.zip" for name, url, _ in WHEELS],
                "hash": [h for _, _, h in WHEELS],
            }
        },
    }
    out = ROOT / "bucket" / "phonomill-openvino.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(manifest, indent=4) + "\n", encoding="utf-8")
    print(f"Wrote {out} ({len(WHEELS)} wheels)")


if __name__ == "__main__":
    main()
