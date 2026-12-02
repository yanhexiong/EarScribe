"""ONNX Runtime device selection shared by the local alignment and subtitle workers."""

import ctypes
import json
import os
import sys
from pathlib import Path

import onnxruntime as ort


CPU = "CPUExecutionProvider"
DIRECTML = "DmlExecutionProvider"
OPENVINO = "OpenVINOExecutionProvider"
CUDA = "CUDAExecutionProvider"
_dlls = []
_prepared = set()


def inference_device(legacy="cpu"):
    return os.environ.get("LISTENING_INFERENCE_DEVICE", legacy)


def diagnostics(device, provider, actual_name=None):
    return {
        "actualProfile": os.environ.get("LISTENING_INFERENCE_PROFILE", "cpu"),
        "actualDevice": actual_name or os.environ.get("LISTENING_INFERENCE_DEVICE_NAME") or device,
        "executionProvider": provider,
        "fallbackReason": os.environ.get("LISTENING_INFERENCE_FALLBACK") or None,
    }


def prepare_provider(device):
    if device in _prepared:
        return
    if device.startswith("openvino-"):
        libs = os.environ.get("LISTENING_OPENVINO_EP_LIBS")
        if libs:
            libdir = Path(libs)
            if sys.platform == "win32":
                _dlls.append(os.add_dll_directory(str(libdir)))
                _dlls.append(ctypes.WinDLL(str(libdir / "openvino.dll")))
            elif sys.platform.startswith("linux"):
                lib = next(libdir.glob("libopenvino.so.2541*"), None)
                if lib is None:
                    raise RuntimeError("OpenVINO EP library 2025.4.1 is missing")
                _dlls.append(ctypes.CDLL(str(lib), mode=ctypes.RTLD_GLOBAL))
    elif device == "cuda":
        ort.preload_dlls(directory="")
    _prepared.add(device)


def provider_options(device, cache_group):
    if device == "cpu":
        return [CPU]
    if device == "directml":
        providers = [(DIRECTML, {"device_id": os.environ.get("LISTENING_DML_ADAPTER_ID", "0")})]
    elif device.startswith("openvino-"):
        target = device.split("-", 1)[1].upper()
        config = {}
        root = os.environ.get("LISTENING_INFERENCE_CACHE")
        if root:
            directory = Path(root) / cache_group / target.lower()
            directory.mkdir(parents=True, exist_ok=True)
            config[target] = {"CACHE_DIR": str(directory)}
        providers = [(OPENVINO, {"device_type": target, "load_config": json.dumps(config)})]
    elif device == "cuda":
        providers = [(CUDA, {"cudnn_conv_algo_search": "HEURISTIC", "use_tf32": "0"})]
    else:
        raise ValueError("Unsupported ONNX inference device: " + device)
    expected = providers[0][0]
    if expected not in ort.get_available_providers():
        raise RuntimeError(expected + " is not available in this runtime")
    prepare_provider(device)
    return providers + [CPU]


def configure_session(options, device):
    if device != "cpu":
        options.add_session_config_entry("session.record_ep_graph_assignment_info", "1")
    if device == "directml":
        options.enable_mem_pattern = False
        options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
    return options


def verify_session(session, device, cache_group):
    session.disable_fallback()
    selection = provider_options(device, cache_group)[0]
    expected = selection if isinstance(selection, str) else selection[0]
    if session.get_providers()[0] != expected:
        raise RuntimeError(expected + " failed to activate")
    if expected != CPU and not any(
        item.ep_name == expected and item.get_nodes()
        for item in session.get_provider_graph_assignment_info()
    ):
        raise RuntimeError(expected + " was assigned no inference nodes")
    name = "CPU" if device == "cpu" else None
    return diagnostics(device, expected, name)
