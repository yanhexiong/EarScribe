"""Build-time PyTorch only: export the official English wav2vec2 bundle to ONNX/int8."""

import argparse
import hashlib
import json
from pathlib import Path

import numpy as np
import onnxruntime as ort
import torch
import torchaudio
from onnxruntime.quantization import QuantType, quantize_dynamic

p = argparse.ArgumentParser()
p.add_argument("--output", required=True)
p.add_argument("--large", action="store_true")
a = p.parse_args()
root = Path(a.output)
root.mkdir(parents=True, exist_ok=True)
torch.set_num_threads(4)
bundle = (
    torchaudio.pipelines.WAV2VEC2_ASR_LARGE_LV60K_960H
    if a.large
    else torchaudio.pipelines.WAV2VEC2_ASR_BASE_960H
)
model = bundle.get_model(dl_kwargs={"model_dir": str(root)}).eval()


class Emissions(torch.nn.Module):
    def __init__(self, net):
        super().__init__()
        self.net = net

    def forward(self, audio):
        return self.net(audio)[0]


wrapper = Emissions(model).eval()
fp, quant = root / "english-ctc.fp32.onnx", root / "english-ctc.int8.onnx"
torch.onnx.export(
    wrapper,
    (torch.zeros(1, 32000),),
    str(fp),
    input_names=["audio"],
    output_names=["emissions"],
    dynamic_axes={"audio": {1: "samples"}, "emissions": {1: "frames"}},
    opset_version=17,
    dynamo=False,
)
quantize_dynamic(
    str(fp),
    str(quant),
    weight_type=QuantType.QInt8,
    per_channel=True,
    # AVX2 U8S8 accumulation can saturate. ORT recommends reduced-range signed
    # weights on these CPUs; the initial full-range artifact produced all blanks.
    reduce_range=True,
    op_types_to_quantize=["MatMul", "Gemm"],
)
options = ort.SessionOptions()
options.intra_op_num_threads = 1
options.inter_op_num_threads = 1
session = ort.InferenceSession(str(fp), options, providers=["CPUExecutionProvider"])
errors = []
for size in [16000, 48000]:
    audio = np.random.default_rng(size).normal(0, 0.05, (1, size)).astype("float32")
    with torch.inference_mode():
        expected = wrapper(torch.from_numpy(audio)).numpy()
    observed = session.run(None, {"audio": audio})[0]
    errors.append(
        {"samples": size, "maxAbsError": float(np.max(np.abs(expected - observed)))}
    )
metadata = {
    "bundle": "WAV2VEC2_ASR_LARGE_LV60K_960H" if a.large else "WAV2VEC2_ASR_BASE_960H",
    "labels": bundle.get_labels(),
    "sampleRate": bundle.sample_rate,
    "strideSamples": 320,
    "parameterCount": sum(p.numel() for p in model.parameters()),
    "quantization": {
        "storage": "int8",
        "dynamic": True,
        "perChannel": True,
        "reduceRange": True,
    },
    "dynamicExportChecks": errors,
    "files": {
        file.name: {
            "bytes": file.stat().st_size,
            "sha256": hashlib.sha256(file.read_bytes()).hexdigest(),
        }
        for file in [fp, quant]
    },
}
(root / "metadata.json").write_text(json.dumps(metadata, indent=2))
print(json.dumps(metadata))
