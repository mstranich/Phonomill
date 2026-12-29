# -*- mode: python ; coding: utf-8 -*-
"""PyInstaller one-directory spec for Phonomill (phonomill.exe + phonomill-gui.exe).

Both executables share a single `_internal/` directory. NVIDIA CUDA libraries
are excluded from the base archive and provided separately by `phonomill-cuda`.
"""

from pathlib import Path
from PyInstaller.utils.hooks import collect_data_files, collect_submodules

ROOT = Path(SPECPATH).parent.resolve()

datas = [
    (str(ROOT / "assets"), "assets"),
    (str(ROOT / "phonomill" / "q4.json"), "phonomill"),
    (str(ROOT / "phonomill" / "large-q4.json"), "phonomill"),
    (str(ROOT / "frontend" / "dist" / "browser"), "frontend/dist/browser"),
    (str(ROOT / "frontend" / "dist" / "desktop"), "frontend/dist/desktop"),
    (str(ROOT / "index.html"), "."),
    (str(ROOT / "js"), "js"),
    (str(ROOT / "vendor"), "vendor"),
    (str(ROOT / "LICENSE"), "."),
    (str(ROOT / "NOTICE"), "."),
]
datas += collect_data_files("webview")
datas += collect_data_files("wasmtime")

hiddenimports = [
    "uvicorn.logging",
    "uvicorn.loops",
    "uvicorn.loops.auto",
    "uvicorn.protocols",
    "uvicorn.protocols.http",
    "uvicorn.protocols.http.auto",
    "uvicorn.protocols.websockets",
    "uvicorn.protocols.websockets.auto",
    "uvicorn.lifespan",
    "uvicorn.lifespan.on",
    "phonomill.engine",
    "phonomill.tts",
    "phonomill.tts_runtime",
    "phonomill.tts_api",
    "phonomill.desktop",
    "phonomill.tray",
    "phonomill.windows_memory",
    "pystray._win32",
    "PIL._tkinter_finder",
]
hiddenimports += collect_submodules("webview")
hiddenimports += collect_submodules("packaging")

excludes = [
    "nvidia",
    "nvidia.cublas",
    "nvidia.cudnn",
    "nvidia.cuda_runtime",
    "nvidia.cufft",
    "nvidia.curand",
    "nvidia.cuda_nvrtc",
    "openvino",
    "openvino_telemetry",
    "pytest",
    "playwright",
    "openai",
    "ruff",
    "tkinter",
]

a = Analysis(
    [str(ROOT / "serve.py")],
    pathex=[str(ROOT)],
    binaries=[],
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=excludes,
    noarchive=False,
)

# Exclude NVIDIA CUDA DLLs and ONNX Runtime GPU provider DLLs from the base archive.
# They are provided separately by `phonomill-cuda` to keep the base package small.
_GPU_DLL_PREFIXES = (
    "cublas",
    "cudnn",
    "cudart",
    "cufft",
    "curand",
    "nvrtc",
    "nvjitlink",
    "onnxruntime_providers_cuda",
    "onnxruntime_providers_tensorrt",
)
a.binaries = [
    b for b in a.binaries
    if not Path(b[0]).name.lower().startswith(_GPU_DLL_PREFIXES)
]

pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="phonomill",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=False,
    icon=str(ROOT / "assets" / "phonomill.ico"),
)

coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    upx_exclude=[],
    name="phonomill",
)
