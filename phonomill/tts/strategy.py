"""Hardware execution strategies for ONNX TTS models (CPU, CUDA, optional OpenVINO iGPU)."""

from __future__ import annotations

import importlib.util
import os
import sys
from abc import ABC, abstractmethod
from pathlib import Path
from typing import Any

import numpy as np


def openvino_site_dirs() -> list[Path]:
    """Locate optional OpenVINO site-packages directories for source and packaged installs."""
    dirs: list[Path] = []
    seen: set[str] = set()

    def _add(path: Path) -> None:
        if path.is_dir() and (path / "openvino").is_dir():
            key = str(path).lower()
            if key not in seen:
                seen.add(key)
                dirs.append(path)

    # 1. Explicit override
    override = os.environ.get("PHONOMILL_OPENVINO_DIR")
    if override:
        _add(Path(override))

    # 2. Installed Scoop companion package: <scoop>/apps/phonomill-openvino/current
    exe_dir = Path(sys.executable).parent
    for candidate in (
        exe_dir / "openvino",
        exe_dir.parent.parent / "phonomill-openvino" / "current",
    ):
        _add(candidate)

    return dirs


def _configure_openvino_path() -> None:
    for d in openvino_site_dirs():
        s = str(d)
        if s not in sys.path:
            sys.path.append(s)


def resolve_openvino_igpu_device(core: Any) -> str | None:
    """Return the first integrated Intel GPU device exposed by OpenVINO, if any."""
    candidates: list[str] = []
    for d in core.available_devices:
        if not d.startswith("GPU"):
            continue
        candidates.append(d)
        try:
            dev_type = str(core.get_property(d, "DEVICE_TYPE"))
            if "INTEGRATED" in dev_type.upper():
                return d
        except Exception:  # noqa: BLE001
            pass
        try:
            full_name = str(core.get_property(d, "FULL_DEVICE_NAME"))
            if "intel" in full_name.lower() or "(igpu)" in full_name.lower():
                return d
        except Exception:  # noqa: BLE001
            pass
    return candidates[0] if candidates else None


def openvino_available() -> bool:
    """True when the optional `openvino` package is installed and exposes an Intel iGPU."""
    _configure_openvino_path()
    if importlib.util.find_spec("openvino") is None:
        return False
    try:
        import openvino as ov

        return resolve_openvino_igpu_device(ov.Core()) is not None
    except Exception:  # noqa: BLE001
        return False


class OpenVinoSessionAdapter:
    """Minimal onnxruntime.InferenceSession-compatible wrapper backed by OpenVINO GPU."""

    def __init__(self, onnx_path: Path, device: str | None = None):
        _configure_openvino_path()
        import openvino as ov

        core = ov.Core()
        target = device or resolve_openvino_igpu_device(core) or "GPU.0"
        ov_model = core.read_model(str(onnx_path))
        self._compiled = core.compile_model(ov_model, target)
        self._input_names = [inp.get_any_name() for inp in self._compiled.inputs]
        self._output_names = [out.get_any_name() for out in self._compiled.outputs]

    def get_inputs(self):
        class _Node:
            def __init__(self, name: str):
                self.name = name

        return [_Node(n) for n in self._input_names]

    def get_outputs(self):
        class _Node:
            def __init__(self, name: str):
                self.name = name

        return [_Node(n) for n in self._output_names]

    def run(self, output_names: list[str] | None, feed: dict[str, np.ndarray]) -> list[np.ndarray]:
        req = self._compiled.create_infer_request()
        res = req.infer(feed)
        if output_names is None:
            return [np.asarray(res[out]) for out in self._compiled.outputs]
        out_map = {out.get_any_name(): np.asarray(res[out]) for out in self._compiled.outputs}
        return [out_map[n] for n in output_names]


class DeviceStrategy(ABC):
    name: str

    @abstractmethod
    def create_session(self, onnx_path: Path) -> Any: ...


class CpuStrategy(DeviceStrategy):
    def __init__(self, threads: int = 4):
        self.name = "cpu"
        self.threads = max(1, min(64, int(threads)))

    def create_session(self, onnx_path: Path) -> Any:
        import onnxruntime as ort

        opts = ort.SessionOptions()
        opts.intra_op_num_threads = self.threads
        opts.inter_op_num_threads = 1
        opts.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
        opts.log_severity_level = 3
        opts.add_session_config_entry("session.intra_op.allow_spinning", "0")
        return ort.InferenceSession(str(onnx_path), sess_options=opts, providers=["CPUExecutionProvider"])


class CudaStrategy(DeviceStrategy):
    def __init__(self, threads: int = 4):
        self.name = "cuda"
        self.threads = max(1, min(64, int(threads)))

    def create_session(self, onnx_path: Path) -> Any:
        import onnxruntime as ort

        from .. import engine as _engine  # noqa: F401 - ensures CUDA DLL dirs are configured

        opts = ort.SessionOptions()
        opts.intra_op_num_threads = self.threads
        opts.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
        opts.log_severity_level = 3
        opts.add_session_config_entry("session.intra_op.allow_spinning", "0")
        s = ort.InferenceSession(
            str(onnx_path),
            sess_options=opts,
            providers=["CUDAExecutionProvider", "CPUExecutionProvider"],
        )
        if "CUDAExecutionProvider" not in s.get_providers():
            raise RuntimeError(
                "CUDAExecutionProvider unavailable. Install CUDA libraries "
                "(for Scoop: `scoop install phonomill-cuda`) or choose CPU."
            )
        return s


class OpenVinoIgpuStrategy(DeviceStrategy):
    def __init__(self, device_id: str | None = None):
        self.name = "igpu"
        self.device_id = device_id

    def create_session(self, onnx_path: Path) -> Any:
        if not openvino_available():
            raise RuntimeError(
                "Intel iGPU via OpenVINO is not available in this environment. "
                "Install `phonomill-openvino` (Scoop) or `openvino` (source)."
            )
        return OpenVinoSessionAdapter(onnx_path, self.device_id)


def build_device_strategy(device: str, threads: int = 4) -> DeviceStrategy:
    dev = (device or "cpu").strip().lower()
    if dev == "cpu":
        return CpuStrategy(threads=threads)
    if dev == "cuda":
        return CudaStrategy(threads=threads)
    if dev == "igpu":
        return OpenVinoIgpuStrategy()
    raise ValueError(f"Unsupported TTS device: {device!r}. Choose 'cpu', 'cuda', or 'igpu'.")
