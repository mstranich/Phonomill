"""Tests for packaged/frozen paths, autostart, CUDA discovery, and stdio guards."""

from __future__ import annotations

import os
import sys

import pytest

import serve
from phonomill import autostart, catalog, engine
from phonomill.tts import strategy as tts_strategy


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


def test_openvino_site_dirs_discovers_override_and_scoop_sibling(monkeypatch, tmp_path):
    override = tmp_path / "override_ov"
    (override / "openvino").mkdir(parents=True)

    apps = tmp_path / "scoop" / "apps"
    phonomill_cur = apps / "phonomill" / "current"
    ov_cur = apps / "phonomill-openvino" / "current"
    phonomill_cur.mkdir(parents=True)
    (ov_cur / "openvino").mkdir(parents=True)

    monkeypatch.setenv("PHONOMILL_OPENVINO_DIR", str(override))
    monkeypatch.setattr(sys, "executable", str(phonomill_cur / "phonomill.exe"))

    found = tts_strategy.openvino_site_dirs()
    assert override in found
    assert ov_cur in found


def test_resolve_openvino_igpu_device_prefers_integrated_gpu():
    class _FakeCore:
        available_devices = ["CPU", "GPU.0", "GPU.1"]

        def get_property(self, dev, prop):
            if dev == "GPU.0" and prop == "DEVICE_TYPE":
                return "Type.DISCRETE"
            if dev == "GPU.0" and prop == "FULL_DEVICE_NAME":
                return "NVIDIA GeForce RTX 3080 Ti (dGPU)"
            if dev == "GPU.1" and prop == "DEVICE_TYPE":
                return "Type.INTEGRATED"
            if dev == "GPU.1" and prop == "FULL_DEVICE_NAME":
                return "Intel(R) UHD Graphics 770 (iGPU)"
            return ""

    assert tts_strategy.resolve_openvino_igpu_device(_FakeCore()) == "GPU.1"


def test_version_and_proactor_reset_filter():
    from types import SimpleNamespace

    import phonomill
    from phonomill import app as app_mod

    assert phonomill.__version__ == "0.2.1"

    forwarded = []

    class _FakeLoop:
        def __init__(self):
            self.handler = None

        def get_exception_handler(self):
            return self.handler

        def set_exception_handler(self, h):
            self.handler = h

        def default_exception_handler(self, ctx):
            forwarded.append(ctx)

    def _call_connection_lost():
        pass

    def _other():
        pass

    loop = _FakeLoop()
    app_mod._install_proactor_reset_filter(loop)
    loop.handler(
        loop,
        {
            "exception": ConnectionResetError(10054, "reset"),
            "handle": SimpleNamespace(_callback=_call_connection_lost),
        },
    )
    assert forwarded == []

    real_ctx = {
        "exception": RuntimeError("boom"),
        "handle": SimpleNamespace(_callback=_other),
    }
    loop.handler(loop, real_ctx)
    assert forwarded == [real_ctx]
