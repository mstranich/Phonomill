"""Generate bucket/phonomill-cuda.json from the pinned NVIDIA wheels in uv.lock."""

from __future__ import annotations

import json
import tomllib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

# Wheels required by onnxruntime-gpu 1.24.4 on Windows x64 (provider + NVIDIA cu12).
CUDA_PACKAGES = (
    "onnxruntime-gpu",
    "nvidia-cublas-cu12",
    "nvidia-cudnn-cu12",
    "nvidia-cuda-runtime-cu12",
    "nvidia-cufft-cu12",
    "nvidia-curand-cu12",
    "nvidia-cuda-nvrtc-cu12",
)


def main() -> None:
    lock = tomllib.loads((ROOT / "uv.lock").read_text(encoding="utf-8"))
    by_name: dict[str, list[dict]] = {}
    for pkg in lock.get("package", []):
        by_name.setdefault(pkg["name"], []).append(pkg)

    urls: list[str] = []
    hashes: list[str] = []
    total_bytes = 0
    versions: list[str] = []

    for name in CUDA_PACKAGES:
        candidates = by_name.get(name) or []
        wheel = None
        pkg_version = None
        for pkg in candidates:
            for w in pkg.get("wheels", []):
                if "win_amd64" in w["url"]:
                    wheel = w
                    pkg_version = pkg["version"]
                    break
            if wheel:
                break
        if not wheel:
            raise SystemExit(f"No win_amd64 wheel for {name} in uv.lock")
        # Scoop treats .whl as a ZIP archive when a .zip suffix is appended via #/.
        urls.append(wheel["url"] + "#/" + Path(wheel["url"]).name + ".zip")
        hashes.append(wheel["hash"])
        total_bytes += int(wheel.get("size") or 0)
        versions.append(f"{name}={pkg_version}")

    manifest = {
        "version": "12.9",
        "description": "Pinned NVIDIA CUDA 12 libraries for Phonomill GPU acceleration",
        "homepage": "https://github.com/phonomill/phonomill",
        "license": {
            "identifier": "Proprietary",
            "url": "https://docs.nvidia.com/cuda/eula/index.html",
        },
        "notes": [
            "Installed alongside Phonomill for NVIDIA GPU acceleration.",
            f"Pinned wheels: {', '.join(versions)}",
        ],
        "architecture": {
            "64bit": {
                "url": urls,
                "hash": hashes,
            }
        },
        "post_install": [
            "$phonomill = appdir phonomill",
            "if ($phonomill) {",
            "    $capi = Join-Path $phonomill 'current\\_internal\\onnxruntime\\capi'",
            "    $src = Join-Path $dir 'onnxruntime\\capi\\onnxruntime_providers_cuda.dll'",
            "    if ((Test-Path $capi) -and (Test-Path $src)) {",
            "        Copy-Item -Force $src (Join-Path $capi 'onnxruntime_providers_cuda.dll')",
            "    }",
            "}",
        ],
        "pre_uninstall": [
            "$phonomill = appdir phonomill",
            "if ($phonomill) {",
            "    $dst = Join-Path $phonomill 'current\\_internal\\onnxruntime\\capi\\onnxruntime_providers_cuda.dll'",
            "    if (Test-Path $dst) { Remove-Item -Force $dst }",
            "}",
        ],
    }

    out = ROOT / "bucket" / "phonomill-cuda.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(manifest, indent=4) + "\n", encoding="utf-8")
    print(f"Wrote {out} ({len(urls)} wheels, {total_bytes / 1e6:.1f} MB download)")


if __name__ == "__main__":
    main()
