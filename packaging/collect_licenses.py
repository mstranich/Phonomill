"""Collect third-party licenses into the packaged distribution directory."""

from __future__ import annotations

import importlib.metadata
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SKIP_PREFIXES = ("nvidia-", "pytest", "playwright", "ruff", "openai", "pyinstaller", "phonomill")


def collect_licenses(dest_dir: Path) -> int:
    dest_dir.mkdir(parents=True, exist_ok=True)
    shutil.copy2(ROOT / "LICENSE", dest_dir / "PHONOMILL-LICENSE.txt")
    if (ROOT / "NOTICE").is_file():
        shutil.copy2(ROOT / "NOTICE", dest_dir / "PHONOMILL-NOTICE.txt")

    count = 1
    for dist in sorted(importlib.metadata.distributions(), key=lambda d: (d.metadata["Name"] or "").lower()):
        name = (dist.metadata["Name"] or "").strip()
        if not name or name.lower().startswith(SKIP_PREFIXES):
            continue
        files = list(dist.files or [])
        license_files = [
            f
            for f in files
            if any(
                part.lower().startswith(("license", "copying", "notice"))
                for part in f.parts
            )
            and f.suffix.lower() not in (".py", ".pyc", ".pyd", ".dll")
        ]
        for lf in license_files:
            src = Path(dist.locate_file(lf))
            if src.is_file():
                safe_name = f"{name}-{src.name}".replace("/", "_").replace("\\", "_")
                shutil.copy2(src, dest_dir / safe_name)
                count += 1
    return count


if __name__ == "__main__":
    target = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "dist" / "phonomill" / "LICENSES"
    total = collect_licenses(target)
    print(f"Collected {total} license files into {target}")
