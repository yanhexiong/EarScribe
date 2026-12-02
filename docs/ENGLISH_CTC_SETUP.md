# 本地英文对齐：首次准备、缓存和回退

默认英文 BASE ONNX 标准 CTC 使用20秒块、左右各1秒上下文、检查点回溯。第27轮起使用Numba编译的同一递推，缺少编译依赖的旧环境保留NumPy参考实现。**第十轮起，新客户端自动下载固定公开fp32并本地量化；不需要部署者托管成品，也不安装PyTorch。** 已有第七轮自建int8缓存继续使用。所有自动文稿仍须人工确认。

## 一次安装 OCR 和 CTC

需要Node24、pnpm和[uv](https://docs.astral.sh/uv/getting-started/installation/)。仓库根目录执行：

```bash
bash scripts/setup-local-inference.sh
# 以下兼容入口安装同一环境
bash scripts/setup-english-ctc.sh
bash scripts/setup-subtitle-ocr.sh
```

环境位于 `~/.cache/listening/local-inference`，遵循 `XDG_CACHE_HOME`。包含RapidOCR3.4.1、ONNX Runtime1.31.0、NumPy2.4.6、onnx1.17.0、ml_dtypes0.5.3、SoundFile和num2words，以及Numba0.68.1/llvmlite0.50.0；不含Torch/Torchaudio。`LISTENING_LOCAL_INFERENCE_ENV`可同时改变安装和运行位置，`LISTENING_CTC_PYTHON` / `LISTENING_OCR_PYTHON`可分别覆盖解释器。旧环境缺少量化或编译依赖时重新运行上述安装命令。

CUDA OCR单独安装，避免CPU/GPU两种ORT覆盖：

```bash
LISTENING_OCR_DEVICE=cuda bash scripts/setup-subtitle-ocr.sh
```

## 默认首次准备

1. 既有 `english-ctc-v1/english-ctc.int8.onnx` 通过9227成品校验则直接复用，不重新下载。
2. 无旧缓存时下载 [Xenova固定版本](https://huggingface.co/Xenova/wav2vec2-base-960h/tree/a19f851b3d42865797e410752b4c570c871e4825/onnx) 的 `model.onnx`，377887594字节。
3. 校验fp32，执行 `quantize_dynamic`，QInt8、per-channel、reduce_range，仅MatMul/Gemm；校验成品，原子发布，清除fp32和临时文件。最终缓存122446098字节。
4. 两种已验证成品使用各自输入约定；c956成品明确**不做波形归一化**，包括直接用URL提供同一成品的情况。

| 文件             | 完整SHA256                                                         |
| ---------------- | ------------------------------------------------------------------ |
| 公开fp32         | `e46614273f03ff4b87923a965e417fa72004825522cb007c9c25633b8475490d` |
| 默认本地量化int8 | `c9567efbe9c1b350c00a89a4cc9afa8456e83f0a632847ac176db66d8dee9a4a` |
| 兼容旧自建int8   | `9227cd180d8b20d1691797503ed65d9ea72887f9ed6f8bd45c045746b6d7bb00` |

可显式提前准备，不涉及应用数据或模型服务配置：

```bash
pnpm exec tsx scripts/setup-english-ctc-model.ts
# 镜像保留固定revision及SHA验证
HF_ENDPOINT=https://hf-mirror.com pnpm exec tsx scripts/setup-english-ctc-model.ts
```

下载按字节上报进度；量化显示独立任务详情，不伪造百分比。量化进程实测约797MiB（固定 ORT 1.31.0/onnx 1.17.0 时跳过 ORT 内部一次多余的整模型深拷贝重载，成品 SHA 不变；其他版本走 ORT 原路径，约1.2GiB）：下载前、量化前都检查Node24报告的可用内存（含cgroup限制），至少1000MiB才启动。这个检查不能预留内存；其他进程随后抢占内存仍是限制。后续推理不需要这笔一次性量化内存。详细测量见[第十轮报告](ACCEPTANCE_ROUND10_20261019.md)。

缺Python/模块、下载中断、任一SHA不符、内存不足或推理失败均记录具体warning并回退DTW。用户取消整个任务时停止下载/子进程、清理临时文件，不启动DTW。源或成品校验不会被镜像、环境变量或已存在的文件绕过。

## 自定义预构建覆盖

```bash
export LISTENING_CTC_MODEL_URL='https://your-model-host.example/english-ctc.int8.onnx'
export LISTENING_CTC_MODEL_SHA256='9227cd180d8b20d1691797503ed65d9ea72887f9ed6f8bd45c045746b6d7bb00'
pnpm exec tsx scripts/setup-english-ctc-model.ts
```

显式URL必须配SHA，优先于默认准备和旧缓存；其他SHA隔离存储。支持同架构的`audio`和`input_values`词表映射，不保证任意ONNX兼容。普通未知HF模型沿用归一化约定；默认c956成品按已验证的raw输入执行。不要填写`.pth`地址。

## 重点试听与模型记录

### 声学特征与编译缓存

识别任务会在文字产生前计算只依赖音频的声学特征。特征存于应用数据目录的 `ctc-emissions/`，按音频内容、模型SHA和窗口参数区分，校验内容后复用，512 MiB LRU淘汰。删除材料会清理其缓存所有权；其他材料共用的同一缓存仍可保留。Numba编译缓存另存同一数据目录的 `ctc-numba/`，不会写入仓库。

改稿后对相同音频范围重新对齐可以复用；任意单句重新裁剪的音频拥有不同的哈希和窗口上下文，本轮没有让它直接截取整轨特征。缓存命中仍需运行文本动态规划及VAD复核，不能把缓存命中当作已经人工确认。部署者设置的 `MALLOC_*` 会继承给本地推理进程；应用不再自动注入Node专用分配器参数。

### 试听标记

默认不额外跑DTW交叉检查。边界词最小后验阈值：自建9227为0.00032，默认c956为0.0005（仅调参视频选定，主视频验证）。`alignmentReview.modelSha256`及任务的`alignmentModelSha256`记录完整成品SHA；引擎标签仍含SHA前12位。未知旧记录可没有这两个字段。

`needsListeningReview`不是确认状态，无标记不代表无误。播放保持独立`playbackStartMs/playbackEndMs`及250ms共享上限。显式`crossCheck:true`仅供开发诊断，不覆盖CTC边界。

## 开发者导出

`setup-english-ctc-build.sh`与`export-english-ctc.py`仍用于复现旧自建模型，依赖Torch，不属于客户端首次准备流程。无需为默认流程发布任何公共资源。历史候选和第九轮未准入结论保留在相应验收报告中；当前准入以第十轮的用户决策为准。
