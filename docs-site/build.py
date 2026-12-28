"""Prepares the Phonomill documentation site without modifying docs/.

Copies docs/user-guide/ to artifacts/docs-site/docs (at the site root), copies
docs/design/ to artifacts/docs-site/docs/design, copies the Phonomill logo to
assets/, rewrites relative links, and copies docs-site/assets/ to stylesheets/.

Usage:
  uv run docs-site/build.py                   prepare sources (latest stable tag if present)
  uv run docs-site/build.py --worktree-guide  use docs/user-guide from the working tree
  uv run docs-site/build.py --finalize        post-process built HTML
"""

from __future__ import annotations

import argparse
import io
import os
import re
import shutil
import subprocess
import tarfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / "docs"
SITE_ASSETS = ROOT / "docs-site" / "assets"
WORK = ROOT / "artifacts" / "docs-site"
OUTPUT = WORK / "docs"
SITE = WORK / "site"
GUIDE = "user-guide"
SUB_SECTIONS = ("design",)
REPO_BLOB = "https://github.com/mstranich/Phonomill/blob/main/"

LINK = re.compile(r"(\]\()([^)\s#]+)(#[^)\s]*)?(\))")


def published_path(path: Path) -> Path:
    if path.parts and path.parts[0] == GUIDE:
        return Path(*path.parts[1:])
    return path


def source_path(page: Path) -> Path:
    relative = page.relative_to(OUTPUT)
    if relative.parts[0] in SUB_SECTIONS:
        return relative
    return Path(GUIDE) / relative


def rewrite_links(page: Path) -> None:
    text = page.read_text(encoding="utf-8")
    source = source_path(page)
    published = published_path(source)

    def replace(match: re.Match[str]) -> str:
        prefix, target, anchor, suffix = match.groups()
        anchor = anchor or ""
        if re.match(r"^[a-z]+:", target) or target.startswith("/"):
            return match.group(0)
        resolved = Path(os.path.normpath(source.parent / target))
        if (resolved.parts and resolved.parts[0] == "..") or (
            resolved.parts and resolved.parts[0] not in (GUIDE, *SUB_SECTIONS) and source.parts[0] in SUB_SECTIONS
        ):
            repo_path = Path(os.path.normpath(Path("docs") / resolved))
            target = REPO_BLOB + repo_path.as_posix()
        else:
            target = Path(os.path.relpath(published_path(resolved), published.parent)).as_posix()
        return f"{prefix}{target}{anchor}{suffix}"

    page.write_text(LINK.sub(replace, text), encoding="utf-8")


def git(*args: str) -> subprocess.CompletedProcess[bytes]:
    return subprocess.run(["git", *args], cwd=ROOT, capture_output=True)


def released_guide_ref() -> str | None:
    tags = [t for t in git("tag", "--list", "v*", "--sort=-v:refname").stdout.decode().split() if "-" not in t]
    return next((t for t in tags if git("cat-file", "-e", f"{t}:docs/{GUIDE}").returncode == 0), None)


def copy_guide(use_worktree: bool) -> None:
    ref = None if use_worktree else released_guide_ref()
    if ref is None:
        print(f"Manual from working tree{'' if use_worktree else ' (no matching release tag)'}")
        shutil.copytree(SOURCE / GUIDE, OUTPUT, dirs_exist_ok=True)
        return
    print(f"Manual from {ref}")
    archive = subprocess.run(
        ["git", "archive", ref, f"docs/{GUIDE}"], cwd=ROOT, capture_output=True, check=True
    ).stdout
    extracted = WORK / "guide"
    shutil.rmtree(extracted, ignore_errors=True)
    with tarfile.open(fileobj=io.BytesIO(archive)) as tar:
        tar.extractall(extracted, filter="data")
    shutil.copytree(extracted / "docs" / GUIDE, OUTPUT, dirs_exist_ok=True)


def prepare(use_worktree: bool) -> None:
    if OUTPUT.exists():
        shutil.rmtree(OUTPUT)
    OUTPUT.mkdir(parents=True)
    copy_guide(use_worktree)
    for section in SUB_SECTIONS:
        shutil.copytree(SOURCE / section, OUTPUT / section, dirs_exist_ok=True)

    assets_out = OUTPUT / "assets"
    assets_out.mkdir(parents=True, exist_ok=True)
    shutil.copy2(ROOT / "assets" / "phonomill.svg", assets_out / "phonomill.svg")

    shutil.copytree(SITE_ASSETS, OUTPUT / "stylesheets", dirs_exist_ok=True)

    for page in sorted(OUTPUT.rglob("*.md")):
        rewrite_links(page)

    print(f"Site sources prepared in {OUTPUT.relative_to(ROOT)}")


def finalize() -> None:
    if not SITE.exists():
        print("No built site directory found to finalize.")
        return
    print(f"Finalized site at {SITE.relative_to(ROOT)}")


def main() -> None:
    parser = argparse.ArgumentParser(description="Prepare Phonomill documentation site.")
    parser.add_argument("--worktree-guide", action="store_true")
    parser.add_argument("--finalize", action="store_true")
    args = parser.parse_args()
    if args.finalize:
        finalize()
    else:
        prepare(args.worktree_guide)


if __name__ == "__main__":
    main()
