"""Offline ORT copy-cost diagnostic. Experimental in-place shape reload is NOT production."""

import argparse
import ctypes
import gc
import hashlib
import importlib
import json
import resource
import tempfile
import time
from pathlib import Path
import onnx
from onnxruntime.quantization import QuantType, quantize_dynamic
from onnxruntime.quantization.quant_utils import add_infer_metadata

p = argparse.ArgumentParser()
p.add_argument("--source", required=True)
p.add_argument("--output", required=True)
p.add_argument("--external-shapes", action="store_true")
a = p.parse_args()
events = []


def snapshot(label):
    events.append(
        {
            "phase": label,
            "peakMiB": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024,
        }
    )


def external_shapes(model):
    # This consumes/mutates the original weights, unlike ORT's general helper.
    # It is only appropriate for this diagnostic's known graph, not a general library patch.
    with tempfile.TemporaryDirectory(prefix="ctc-shapes-") as d:
        path = Path(d) / "model.onnx"
        out = Path(d) / "inferred.onnx"
        onnx.save_model(
            model,
            str(path),
            save_as_external_data=True,
            all_tensors_to_one_file=True,
            location="weights.bin",
        )
        gc.collect()
        libc = ctypes.CDLL(None)
        if hasattr(libc, "malloc_trim"):
            libc.malloc_trim(0)
        onnx.shape_inference.infer_shapes_path(str(path), str(out))
        inferred = onnx.load(str(out), load_external_data=False)
        del model.graph.value_info[:]
        model.graph.value_info.extend(inferred.graph.value_info)
        add_infer_metadata(model)
        onnx.external_data_helper.load_external_data_for_model(model, d)
        return model


for module, name in [
    ("quantize", "load_model_with_shape_infer"),
    ("onnx_quantizer", "save_and_reload_model_with_shape_infer"),
]:
    mod = importlib.import_module("onnxruntime.quantization." + module)
    original = (
        external_shapes
        if a.external_shapes and module == "onnx_quantizer"
        else getattr(mod, name)
    )

    def wrapped(*args, _fn=original, _name=name, **kwargs):
        snapshot("before " + _name)
        result = _fn(*args, **kwargs)
        snapshot("after " + _name)
        return result

    setattr(mod, name, wrapped)
snapshot("imports")
start = time.perf_counter()
quantize_dynamic(
    a.source,
    a.output,
    weight_type=QuantType.QInt8,
    per_channel=True,
    reduce_range=True,
    op_types_to_quantize=["MatMul", "Gemm"],
)
snapshot("finished")
with open(a.output, "rb") as f:
    digest = hashlib.file_digest(f, "sha256").hexdigest()
print(
    json.dumps(
        {
            "experimental": a.external_shapes,
            "seconds": time.perf_counter() - start,
            "sha256": digest,
            "bytes": Path(a.output).stat().st_size,
            "events": events,
        }
    )
)
