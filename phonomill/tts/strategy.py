"""Hardware execution strategies for ONNX TTS models (CPU, CUDA, optional OpenVINO iGPU)."""

from __future__ import annotations

import importlib.util
from abc import ABC, abstractmethod
from pathlib import Path
from typing import Any

import numpy as np


def openvino_available() -> bool:
    """True when the optional `openvino` package is installed and exposes an Intel GPU."""
    if importlib.util.find_spec("openvino") is None:
        return False
    try:
        import openvino as ov

        return any(d.startswith("GPU") for d in ov.Core().available_devices)
    except Exception:  # noqa: BLE001
        return False


class OpenVinoSessionAdapter:
    """Minimal onnxruntime.InferenceSession-compatible wrapper backed by OpenVINO GPU."""

    def __init__(self, onnx_path: Path, device: str = "GPU.0"):
        import openvino as ov

        core = ov.Core()
        ov_model = core.read_model(str(onnx_path))
        self._compiled = core.compile_model(ov_model, device)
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
    def __init__(self, device_id: str = "GPU.0"):
        self.name = "igpu"
        self.device_id = device_id

    def create_session(self, onnx_path: Path) -> Any:
        if not openvino_available():
            raise RuntimeError("Intel iGPU via OpenVINO is not available in this environment.")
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
