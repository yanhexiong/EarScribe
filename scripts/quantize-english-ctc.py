"""Quantize a pinned public ONNX export without importing PyTorch."""

import argparse
import hashlib
import json
import sys
import time
from pathlib import Path

import onnx
import onnxruntime
from onnxruntime.quantization import QuantType, quantize_dynamic
from onnxruntime.quantization import onnx_quantizer

try:
    import resource
except ImportError:
    resource = None


def peak_rss_mib():
    if resource is None:
        return None
    units_per_mib = 1024**2 if sys.platform == "darwin" else 1024
    return resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / units_per_mib

# The memory patch below was verified byte-for-byte on exactly these versions;
# any other combination runs ORT's stock path unchanged.
PATCH_VERSIONS = ("1.31.0", "1.17.0")
_stock_reload = onnx_quantizer.save_and_reload_model_with_shape_infer


def _skip_redundant_reload(model):
    """Replacement for ORT's save_and_reload_model_with_shape_infer.

    ONNXQuantizer calls it right after replace_gemm_with_matmul, only to refresh
    shape info for the nodes that rewrite created. ORT's version deep-copies the
    whole ~378 MB ModelProto, saves it and loads it a third time. When the graph
    has no Gemm and no subgraphs the rewrite changed nothing and the model
    already carries shape inference from load_model_with_shape_infer, so the
    reload is an identity; return the model as-is. Otherwise use ORT's own.
    """
    for node in model.graph.node:
        if node.op_type == "Gemm" or any(
            attribute.type in (onnx.AttributeProto.GRAPH, onnx.AttributeProto.GRAPHS)
            for attribute in node.attribute
        ):
            return _stock_reload(model)
    # The stock reload round-trips weights through external data, which leaves an
    # explicit data_location=DEFAULT on every tensor of >= 1024 bytes. Reproduce
    # that marker so the serialized output stays byte-identical.
    for tensor in onnx.external_data_helper._get_initializer_tensors(model):
        if tensor.HasField("raw_data") and sys.getsizeof(tensor.raw_data) >= 1024:
            tensor.data_location = onnx.TensorProto.DEFAULT
    return model


def quantize(source, destination):
    if (onnxruntime.__version__, onnx.__version__) == PATCH_VERSIONS:
        onnx_quantizer.save_and_reload_model_with_shape_infer = _skip_redundant_reload
    quantize_dynamic(
        str(source),
        str(destination),
        weight_type=QuantType.QInt8,
        per_channel=True,
        reduce_range=True,
        op_types_to_quantize=["MatMul", "Gemm"],
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--source", required=True)
    parser.add_argument("--output", required=True)
    args = parser.parse_args()
    started = time.perf_counter()
    print(
        json.dumps({"progress": "本地量化英文 ONNX 模型（无需 PyTorch）"}), flush=True
    )
    quantize(args.source, args.output)
    file = Path(args.output)
    digest = hashlib.sha256()
    with file.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    print(
        json.dumps(
            {
                "result": {
                    "sha256": digest.hexdigest(),
                    "bytes": file.stat().st_size,
                    "seconds": time.perf_counter() - started,
                    "peakRssMiB": peak_rss_mib(),
                }
            }
        ),
        flush=True,
    )
