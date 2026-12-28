"""Tests for packaged/frozen paths, autostart, CUDA discovery, and stdio guards."""

from __future__ import annotations

import os
import sys

import pytest

import serve
from phonomill import autostart, catalog, engine


def test_catalog_source_mode_uses_repo_models(monkeypatch):
    monkeypatch.delenv("PHONOMILL_MODELS_DIR", raising=False)
    monkeypatch.setattr(sys, "frozen", False, raising=False)
    root = catalog.assets_root()
    assert (root / "assets" / "translations.json").is_file()
    assert catalog.models_dir() == root / "models"


def test_catalog_frozen_mode_separates_assets_and_models(monkeypatch, tmp_path):
    bundle_dir = tmp_path / "bundle" / "_internal"
    bundle_dir.mkdir(parents=True)
    local_app = tmp_path / "LocalAppData"
    monkeypatch.delenv("PHONOMILL_MODELS_DIR", raising=False)
    monkeypatch.setenv("LOCALAPPDATA", str(local_app))
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    monkeypatch.setattr(sys, "_MEIPASS", str(bundle_dir), raising=False)

    assert catalog.assets_root() == bundle_dir
    if os.name == "nt":
        assert catalog.models_dir() == local_app / "Phonomill" / "models"
    else:
        assert catalog.models_dir().name == "models"


def test_catalog_models_dir_env_override(monkeypatch, tmp_path):
    custom = tmp_path / "custom-models"
    monkeypatch.setenv("PHONOMILL_MODELS_DIR", str(custom))
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    assert catalog.models_dir() == custom


@pytest.mark.skipif(os.name != "nt", reason="Windows Scoop layout test")
def test_autostart_frozen_prefers_scoop_current(monkeypatch, tmp_path):
    apps = tmp_path / "scoop" / "apps" / "phonomill"
    ver = apps / "0.1.0"
    cur = apps / "current"
    ver.mkdir(parents=True)
    cur.mkdir(parents=True)
    (ver / "phonomill.exe").write_bytes(b"")
    (cur / "phonomill.exe").write_bytes(b"")

    monkeypatch.setattr(sys, "frozen", True, raising=False)
    monkeypatch.setattr(sys, "executable", str(ver / "phonomill.exe"))

    cmd = autostart.command_line()
    expected = f'"{cur / "phonomill.exe"}" --tray'
    assert cmd == expected


@pytest.mark.skipif(os.name != "nt", reason="Windows CUDA DLL discovery test")
def test_engine_cuda_bin_dirs_discovers_override_and_scoop_sibling(monkeypatch, tmp_path):
    override = tmp_path / "override_cuda"
    (override / "nvidia" / "cublas" / "bin").mkdir(parents=True)

    apps = tmp_path / "scoop" / "apps"
    phonomill_cur = apps / "phonomill" / "current"
    cuda_cur = apps / "phonomill-cuda" / "current" / "nvidia" / "cudnn" / "bin"
    phonomill_cur.mkdir(parents=True)
    cuda_cur.mkdir(parents=True)

    monkeypatch.setenv("PHONOMILL_CUDA_DIR", str(override))
    monkeypatch.setattr(sys, "executable", str(phonomill_cur / "phonomill.exe"))

    found = engine.cuda_bin_dirs()
    assert (override / "nvidia" / "cublas" / "bin") in found
    assert cuda_cur in found


@pytest.mark.skipif(os.name != "nt", reason="Windows CUDA library check")
def test_cuda_libraries_available_detects_missing_provider_in_frozen_mode(monkeypatch, tmp_path):
    bundle = tmp_path / "app" / "_internal"
    (bundle / "onnxruntime" / "capi").mkdir(parents=True)
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    monkeypatch.setattr(sys, "_MEIPASS", str(bundle), raising=False)
    monkeypatch.delenv("PHONOMILL_CUDA_DIR", raising=False)
    assert catalog.cuda_libraries_available() is False

    # Add provider DLL + CUDA DLL via PHONOMILL_CUDA_DIR -> True
    (bundle / "onnxruntime" / "capi" / "onnxruntime_providers_cuda.dll").write_bytes(b"")
    cuda_dir = tmp_path / "cuda"
    (cuda_dir / "nvidia" / "cublas" / "bin").mkdir(parents=True)
    (cuda_dir / "nvidia" / "cublas" / "bin" / "cublas64_12.dll").write_bytes(b"")
    monkeypatch.setenv("PHONOMILL_CUDA_DIR", str(cuda_dir))
    assert catalog.cuda_libraries_available() is True


def test_ensure_stdio_handles_none(monkeypatch):
    monkeypatch.setattr(sys, "stdout", None)
    monkeypatch.setattr(sys, "stderr", None)
    try:
        serve._ensure_stdio()
        assert sys.stdout is not None
        assert sys.stderr is not None
        print("windowed-safe")
    finally:
        if sys.stdout is not None:
            sys.stdout.close()
        if sys.stderr is not None:
            sys.stderr.close()
