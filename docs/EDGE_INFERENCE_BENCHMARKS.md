# Edge inference benchmarks

Measured on the Windows 11 x64 host on 2026-12-02. All downloads, models, fixtures, and runtime installs used `phase14-hw-bench` under the requested scratch directory. Approximate times use wall-clock measurements. MB/s is decimal, GiB and MiB are binary.

## Host and deployment verdict

| Hardware        | Observed                                                                                                                                                                                   |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| CPU             | Intel Core Ultra 7 270K Plus, 24 physical cores, 24 logical threads, AVX2                                                                                                                  |
| Memory and disk | 15.72 GiB usable RAM, 6.55 GiB free at one API scan, 59.53 GiB free on the Extensions volume at that scan                                                                                  |
| AMD GPU         | Radeon RX 6600 LE, RDNA 2 / `gfx1032`, driver `32.0.21045.16010`, DXGI adapter 0 with D3D12 support. Registry QWORD dedicated memory `8573157376` bytes (7.984 GiB, displayed as 8.0 GiB). |
| Intel GPU       | The Intel Graphics driver entry `32.0.101.8331` was found. Windows did not report it as an active adapter.                                                                                 |
| NPU             | Intel AI Boost, `PCI\VEN_8086&DEV_AD1D`, PnP status `OK`. OpenVINO full device name `Intel(R) AI Boost`.                                                                                   |
| NVIDIA          | No physical NVIDIA device detected.                                                                                                                                                        |

The suitability API returned `strongly_recommended` with CPU, OpenVINO, and DirectML/Vulkan recommended and CUDA absent. It recommends `small.en` and offers `large-v3-turbo` on the approximately 8 GiB GPU. This benchmark used `small.en`. The CPU slot provides the broadest fallback. On this machine, DirectML produced the fastest CTC and Vulkan produced the fastest Whisper result. OpenVINO NPU handled all three tested workloads and can offload CTC and OCR. Power draw and long-recording performance were outside this benchmark.

## FFmpeg 6.1.1 mirror

An actual direct run through `registry.npmmirror.com` and its CDN redirects downloaded **59,115,099 bytes in 6.7417 s** including SHA-256 verification, or **8.77 MB/s** end to end. The project worker independently downloaded, hashed and unpacked the same assets with Node `zlib`, ran both binaries and installed them into isolated Extensions in **6.6343 s**. Both `-version` commands identified `6.1.1-essentials_build-www.gyan.dev`. All three compressed hashes matched the [upstream release assets](https://github.com/eugeneware/ffmpeg-static/releases/tag/b6.1.1).

| Asset                  |      Bytes | HTTP transfer seconds |   MB/s | SHA-256                                                            |
| ---------------------- | ---------: | --------------------: | -----: | ------------------------------------------------------------------ |
| `ffmpeg-win32-x64.gz`  | 29,581,307 |                4.7000 |  6.294 | `8883a3dffbd0a16cf4ef95206ea05283f78908dbfb118f73c83f4951dcc06d77` |
| `ffprobe-win32-x64.gz` | 29,521,644 |                1.1775 | 25.071 | `f309e6223ad89d2fe54bccd420a7709b66fd27540674e92309578ed491a43c8d` |
| `win32-x64.LICENSE.gz` |     12,148 |                0.2370 |  0.051 | `d751d40ef8ba97bf46964ae203bf88e7c0027b5459946ac758403c1bb032523f` |

The [Gyan archive and SHA-256 sidecar](https://www.gyan.dev/ffmpeg/builds/) both responded HTTP 200 after redirect on a separate HEAD check. The Gyan archive transfer was outside the live benchmark. Range validation, partial download reuse, integrity rejection, and download routing fallback have automated coverage.

## Workloads and results

The speech fixture is 8.848125 seconds of Windows SAPI Zira at 16 kHz mono. Caption images are 720, 960, and 560 pixels wide by 110 pixels high, with three rendered English reference lines. Timings are medians of three warm runs unless labeled first or cold. OCR is per image from three runs of the three-image batch after initial inference. CTC uses the same static 160,000-sample, zero-padded FP32 export across the four timings. Parity compares raw CTC logits against CPU on 442 valid frames of 32 classes. Whisper RTF is inference seconds divided by audio seconds and excludes model load.

### English CTC

| Backend                               | Session creation ms | First call ms | Warm ms | Emissions       | Mean / max absolute logit delta | Top-1 frame agreement |
| ------------------------------------- | ------------------: | ------------: | ------: | --------------- | ------------------------------: | --------------------: |
| ORT CPU 1.32.0, 4 threads             |              545.36 |        364.85 |  333.74 | 442 × 32 finite |                       Reference |             Reference |
| Intel AI Boost, OpenVINO EP 1.24.1    |              616.41 |      7,145.73 |  177.63 | 442 × 32 finite |             0.226715 / 3.500566 |                99.32% |
| Radeon RX 6600 LE, DirectML EP 1.24.4 |              832.13 |        631.19 |   54.36 | 442 × 32 finite |             0.024622 / 0.647448 |                99.55% |
| OpenVINO EP 1.24.1 on Intel CPU       |            1,545.14 |        328.06 |  291.82 | 442 × 32 finite |             0.000189 / 0.001971 |                  100% |

Cold compilation on the NPU occurred during the first call. The ONNX Runtime profile showed one fused OpenVINO NPU call and zero CPU calls. The DirectML profile showed 430 DML node calls and 132 CPU node calls. The production runner reported its accelerator and a null `fallbackReason` on both paths. DirectML uses sequential execution with memory-pattern optimization disabled. [DirectML EP documentation](https://onnxruntime.ai/docs/execution-providers/DirectML-ExecutionProvider.html)

The production INT8 CTC export gave **209.17 ms** warm on CPU. It gave **1,162.88 ms** warm on NPU and crashed the DirectML process with access violation `0xC0000005` (exit `-1073741819`). The managed runtime selects the verified FP32 export for accelerator CTC and retains the reduced INT8 export for CPU. The FP32 benchmark used the public [wav2vec2-base-960h ONNX export](https://huggingface.co/Xenova/wav2vec2-base-960h) with SHA-256 `e46614273f03ff4b87923a965e417fa72004825522cb007c9c25633b8475490d`.

### Subtitle OCR

| Backend                               | Engine creation ms | Warm ms/image | Exact lines | Provider profile                                                                 |
| ------------------------------------- | -----------------: | ------------: | ----------: | -------------------------------------------------------------------------------- |
| ORT CPU 1.32.0                        |             116.19 |         66.20 |         3/3 | CPU for all three stages                                                         |
| Intel AI Boost, OpenVINO EP 1.24.1    |             100.03 |         21.72 |         3/3 | 3 fused OpenVINO NPU calls each for detection, classification, and recognition   |
| Radeon RX 6600 LE, DirectML EP 1.24.4 |             544.05 |         44.90 |         3/3 | 918, 465, and 894 DML node calls across the stages, plus 6 CPU recognition calls |
| OpenVINO EP 1.24.1 on Intel CPU       |             525.43 |         20.12 |         3/3 | 3 fused OpenVINO CPU calls per stage                                             |

RapidOCR 3.4.1 used PP-OCRv4 detection and classification with English PP-OCRv5 recognition. The NPU accepted the sampled dynamic input and crop shapes. The production NPU OCR process took about **6.29 s** from startup through its first three-caption batch. Automatic OCR tries a ready CUDA, DirectML, or Intel GPU path before the NPU to avoid its first-run and new-shape compilation costs in interactive jobs. Explicit NPU routing is available. The OpenVINO build paired with the ONNX Runtime EP exposed CPU and NPU on this host, so its GPU trials could not run. GenAI OpenVINO 2026.5 listed exactly `['CPU', 'GPU', 'NPU']`. It identified its `GPU` as the AMD `gfx1032 (dGPU)`, and a direct GenAI trial on that target hit `0xC0000005`. This supplied no Intel GPU result. [OpenVINO EP version mapping](https://onnxruntime.ai/docs/execution-providers/OpenVINO-ExecutionProvider.html)

### Whisper English ASR

| Backend                                             | Load / compile ms | First inference ms | Warm inference ms | Warm RTF | Word timestamps |
| --------------------------------------------------- | ----------------: | -----------------: | ----------------: | -------: | --------------: |
| CTranslate2 CPU INT8, 8 threads                     |            877.42 |           1,119.91 |          1,026.39 |  0.11600 |           23/23 |
| Intel AI Boost, OpenVINO GenAI INT8 IR, fresh cache |         19,017.69 |           4,060.00 |          4,012.02 |  0.45343 |           23/23 |
| Intel AI Boost, same model, populated cache         |          1,839.26 |           4,054.52 |          3,608.78 |  0.40786 |           23/23 |
| Intel CPU, OpenVINO GenAI INT8 IR                   |            879.79 |             587.65 |            532.44 |  0.06018 |           23/23 |
| Radeon RX 6600 LE, whisper.cpp Vulkan Q5_1          |            740.07 |           1,645.29 |            225.55 |  0.02549 |           23/23 |

All three production backends recognized the complete passage.

> The red train arrived at seven in the morning. Please close the window before you leave. A small bird landed beside the station.

Vulkan and OpenVINO rendered `seven` as `7`. Against CTranslate2 boundaries, the OpenVINO NPU mean/max deviation was **3.04/40 ms** and Vulkan DTW **15.43/180 ms**. For the first word, CTranslate2 returned 0–200 ms and Vulkan 130–200 ms. These are cross-engine comparisons against a single synthetic fixture. There were no hand-labeled reference boundaries. The Vulkan log reported `using Vulkan0 backend` with the physical Radeon adapter. Peak measured Vulkan process RSS was **157.48 MiB**. A separate Windows WDDM counter run sampled **677.12 MiB** dedicated and **3.93 MiB** shared GPU memory. [Native whisper.cpp binding](https://github.com/mybigday/whisper.node)

The real NPU pipeline used the pre-exported [OpenVINO Whisper small.en INT8 IR](https://huggingface.co/OpenVINO/whisper-small.en-int8-ov) and the app-managed OpenVINO 2026.5 GenAI package. Segment-only mode measured 1,538.34 ms warm (0.17386 RTF). The app uses word-timestamp mode for dictation. [OpenVINO GenAI documentation](https://docs.openvino.ai/2026/openvino-workflow-generative/inference-with-genai.html)

## Runtime verification and limits

- The managed worker deployed the CPU, DirectML and OpenVINO slots concurrently on disk in separate scratch environments. After provisioning a shared UV Python 3.11.16, measured install times were 21.92 s, 14.56 s, and 16.64 s respectively, with downloads already cached. Each slot imported its own ONNX Runtime and advertised the expected provider. The installer checked for absence of `torch`, `torchaudio`, and `torchvision`. Inference on all three exercised profiles ran without PyTorch.
- Windows OpenVINO ONNX Runtime 1.24.1 used a private OpenVINO 2025.4.1 DLL overlay. Loading its EP without the matching runtime failed with Windows loader error 126. Using the newer 2026.5 DLL for the same EP failed with error 127. The independent 2026.5 GenAI process supplied the NPU Whisper path. CTC and OCR keep the two library versions in separate processes.
- CUDA detection, installer argument selection, workload routing, and fallback were exercised with automated tests. The CUDA slot pins ONNX Runtime GPU 1.24.4 for CUDA 12.8 and cuDNN 9. UV separately resolved all 50 dependencies for Windows Python 3.11 in dry-run mode, with no PyTorch packages. Physical CUDA execution and the `large-v3-turbo` variants were outside this host run. [ONNX Runtime CUDA requirements](https://onnxruntime.ai/docs/execution-providers/CUDA-ExecutionProvider.html)
- The RX 6600 LE is RDNA 2. The Windows AMD SDK support table lists selected newer devices. The measured AMD paths were DirectML and Vulkan. [AMD Windows ROCm requirements](https://rocm.docs.amd.com/projects/install-on-windows/en/latest/reference/system-requirements.html)
- Logs and fixtures are in `phase14-hw-bench`, including `ffmpeg-mirror-download.log`, `ffmpeg-worker.log`, `managed-installer-seeded.log`, `bench-*.log`, `production-*.log`, `parity.json`, and `vulkan-vram.json`. Browser previews are in the enclosing scratch directory.
