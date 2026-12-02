# 本地 CPU ASR 评估 · 2026-10-31

## 结论

建议先以 `faster-whisper small.en` 作为本地 CPU ASR 的默认候选：在这条 9:05 音频上 WER 为 4.68%，RTF 0.191，峰值进程树 RSS 约 867 MiB。它比 Parakeet 多用约 49 秒，但错误少 17 词、峰值 RSS 低约 357 MiB，且运行时和模型均为 MIT。若后续提供高准确率选项，可评估 `large-v3-turbo`；其 WER 最低，为 2.05%，代价是约 1.61 GiB 峰值 RSS、1.51 GiB 模型目录和 0.306 RTF。

Parakeet 在本次 8 线程分块方案下最快（RTF 0.098），WER 5.67%，但句尾边界相对参考字幕偏晚，且直接对 545 秒整段调用 sherpa-onnx 2.0.1 时发生 ONNX shape 广播错误。固定窗分块可以跑完，不过 20 秒窗、0.5 秒重叠及拼接均是本次评估选择，不是官方 VAD/拼接实现。暂不建议把它作为首个产品实现。

本轮仅评估了英语识别，不评价中文或双语能力。`small.en` 和 Parakeet TDT v2 是英语模型；`large-v3-turbo` 继承 Whisper 的多语言能力（官方模型卡列 99 种语言），但本轮调用强制设置 `language="en"`。三者都达到低于 1.0 的 RTF。这里的机器给出了 224 个逻辑 CPU，因此 `min(8, 逻辑核数 / 2)` 为 8 线程；这不是典型 8 核笔记本的性能承诺。

## 测试数据和口径

- 音频：R24 隔离副本中的 LTT 视频 A，MP3 时长 545.237 秒，复制到 `~/claude-scratch/round25/asr-eval/input/video-a.mp3`。
- 参考：R23 人工校对稿的英文列，105 个句子、1,710 个规范化词；副本位于 `input/manual-reference.json`。只测英文转写。
- 输入 SHA-256：MP3 `81de163cc7ad40ce7ae6d334854a3d967eb64eb850eefdf07359b0fa02b83f34`；人工稿 JSON `ef7f72cf256265e32f610d0a563b08730dd5b5ff074d11facf37024cb0121e0c`；R24 现有对齐 JSON `cd5860a08b7d223df82363fc5b9f4666db69812b732aab831af23667e0246483`。
- 词规范化与项目 OCR 评估脚本 `scripts/evaluate-subtitle-ocr.py` 一致：小写、`’` 转 `'`，匹配 `[a-z0-9]+(?:'[a-z0-9]+)*`；用 Levenshtein 词错误数除以参考词数得到 WER。完整转写文本是 WER 的主输入，词时间戳流另行比对并用于边界分析。
- 推理固定为 CPU、8 个线程。faster-whisper 使用 `compute_type="int8"`、`beam_size=5`、英文转写、词时间戳；Parakeet 使用 sherpa-onnx greedy search、CPU provider、8 线程。
- 推理 RTF = `inferenceSeconds` / 音频秒数。`模型加载`和`推理`是函数内的子计时；主表的`调用墙钟（含加载）`对应外层包住转写函数的 `processSeconds`，还包含函数内依赖导入、输入载入和转写结果收集等开销，所以这两段子计时不能直接相加推导墙钟。该调用墙钟不包含 Python 解释器启动及进入 `main` 前完成的顶层导入，但包含转写函数内部的延迟依赖导入。Parakeet 的 MP3 解码与 16 kHz 单声道 PCM 转换在外层计时之前，另行报告。加上该转换的 Parakeet 全流程 RTF 为 0.1051。
- 峰值内存每 50 ms 采样整个进程树，并与 `ru_maxrss` 取较大值；候选推理没有子进程，所以此处也是主进程峰值 RSS。结果 JSON 同时保存原始字节数。
- Whisper 的模型/API 内部解码耗时包含在推理阶段；Parakeet 的音频转换阶段单独计时。
- 首次 `small.en` 推理与 Chromium 检查有时间重叠，因此未采用；之后关闭浏览器单独重测并采用 `faster-whisper-small-en-clean.json`。本次机器同时存在后台 QEMU VM 负载，数据用于同环境选型，不代表空载硬件上限。

## 主结果

| 候选                                           | 模型加载 |      推理 | 调用墙钟（含加载） | 推理 RTF | 调用墙钟 RTF |             峰值进程树 RSS |                WER |     词时间戳匹配参考词 | 首尾边界均匹配句子 |
| ---------------------------------------------- | -------: | --------: | -----------------: | -------: | -----------: | -------------------------: | -----------------: | ---------------------: | -----------------: |
| faster-whisper `small.en` int8                 |  0.895 s | 104.024 s |          105.087 s |   0.1908 |       0.1927 |    908,464,128 B (867 MiB) | 80 / 1,710 = 4.68% | 1,659 / 1,710 (97.02%) |  93 / 105 (88.57%) |
| faster-whisper `large-v3-turbo` int8           |  3.297 s | 166.853 s |          170.316 s |   0.3060 |       0.3124 | 1,730,605,056 B (1.61 GiB) | 35 / 1,710 = 2.05% | 1,684 / 1,710 (98.48%) |  99 / 105 (94.29%) |
| sherpa-onnx Parakeet TDT 0.6B v2 int8，28 个窗 |  2.287 s |  53.368 s |           55.821 s |   0.0979 |       0.1024 | 1,283,104,768 B (1.20 GiB) | 97 / 1,710 = 5.67% | 1,665 / 1,710 (97.37%) |  96 / 105 (91.43%) |

所有候选的完整规范化转写词数与逐词时间戳词数一致，序列编辑数均为 0。small.en 为 1,728/1,728，large-v3-turbo 为 1,704/1,704，Parakeet 为 1,753/1,753。Parakeet 的 hyphenated/token piece 会按规范化规则拆成多个词；每个规范化词都保留对应的 token 时间范围，未再使用整块时间戳代替词级时间。

## 时间戳质量

下表将 ASR 词级时间戳中与参考稿精确匹配的词，单调一对一映射回参考句。句子仅在首词和末词都精确匹配时参与统计。数值是 ASR 句界相对参考句界的绝对偏差，单位 ms。

| 候选           | 人工稿句界覆盖 | 对参考句首：中位 / P90 | 对参考句尾：中位 / P90 | 对现有 R24 对齐边界：中位 / P90（句子数） |
| -------------- | -------------: | ---------------------: | ---------------------: | ----------------------------------------: |
| small.en       |       93 / 105 |              300 / 520 |               40 / 160 |           首 300 / 520，尾 40 / 140（92） |
| large-v3-turbo |       99 / 105 |              180 / 340 |               40 / 120 |           首 180 / 340，尾 40 / 120（98） |
| Parakeet       |       96 / 105 |               40 / 140 |              280 / 560 |           首 40 / 140，尾 260 / 500（95） |

当前 R24 参考对齐文件按文本单调配对覆盖 104 / 105 句，剩余参考编号为 `88`。它相对这份参考稿的保存句界偏差是首尾均 0 ms；这是因为当前管线保留了来源字幕时间码，**不是**独立人工波形标注，也不能证明现有强制对齐边界准确。ASR 边界和该文件的比较同样只作与当前保存结果的对照，不作声学真值结论。

因未能同时精确匹配参考句首尾而未计入时间统计的参考编号：small.en 为 `0, 4, 10, 15, 22, 34, 47, 48, 59, 85, 87, 112`；large-v3-turbo 为 `4, 47, 59, 80, 103, 112`；Parakeet 为 `0, 4, 10, 15, 34, 48, 59, 85, 112`。编号取自参考数据，不是连续数组下标。

## Parakeet 分块与解析复核

将全长音频直接交给 Parakeet TDT int8 发生 ONNX Runtime 错误：`/layers.0/self_attn/Add_2` 广播维度 `1816 by 6816` 不兼容。整段结果不作为候选数据。

修正评估使用固定 20 秒窗、0.5 秒重叠、19.5 秒步长，共 28 窗。K2 Sherpa 的 Silero VAD 配置默认 `max_speech_duration = 20` 秒，本实验只把这个数作为窗长参考；没有运行官方 VAD，也没有把 0.5 秒重叠或拼接描述成官方算法。每窗使用 token 的 start/duration 按 SentencePiece/空格前缀恢复词边界，英文解码词和计时词做单调编辑匹配；用词中点落入每窗非重叠核心的规则拼接。固定窗边界可能重复或漏掉词，已通过全稿 WER 衡量，不按参考稿切窗或调参。

20 秒探针原始 token evidence 在 `results/parakeet-token-probe.json`。完整评估保存在 `results/parakeet-tdt-0.6b-v2-int8-final.json`。旧错误解析的整片 JSON 被保留为 `results/parakeet-invalid-word-parsing.json`：当时将一窗内 57 个词都映射为 0.16–19.84 秒；该工件的 WER 和时间戳均明确无效，不能用于主结果。早先整段调用失败日志也保留在 `logs/run-parakeet.log`。

## 模型体积与许可证

字节数来自本机下载目录的实测逻辑大小；模型目录大小与压缩包大小分开列出。

| 候选                                  |                                                   模型目录/权重大小 |      独立安装环境大小（依赖齐全） | 模型许可证 | 主要运行时许可证                    |
| ------------------------------------- | ------------------------------------------------------------------: | --------------------------------: | ---------- | ----------------------------------- |
| faster-whisper `small.en`             |                                          486,123,742 B (463.60 MiB) | 416,962,584 B (397.65 MiB)，23 包 | MIT        | faster-whisper MIT；CTranslate2 MIT |
| faster-whisper `large-v3-turbo`       |                                          1,621,691,291 B (1.51 GiB) |      与 small.en 共用该 23 包环境 | MIT        | faster-whisper MIT；CTranslate2 MIT |
| sherpa-onnx Parakeet TDT 0.6B v2 int8 | 解压 661,436,669 B (630.80 MiB)；tar.bz2 482,468,385 B (460.12 MiB) |    49,562,574 B (47.27 MiB)，7 包 | CC BY 4.0  | sherpa-onnx Apache 2.0              |

两个环境分别安装在 `install-size/faster-whisper/.venv` 和 `install-size/sherpa-onnx/.venv`，各自仅含候选运行时和明确列出的输入依赖；体积为 `du -sb` 实测逻辑字节。Python 3.11.16 安装目录另占 88,775,533 B (84.66 MiB)，由两个 venv 共享，不计入表中 venv 体积。对应锁定清单为 faster-whisper.freeze.txt (`<SCRATCH_DIR>/round25/asr-eval/install-size/faster-whisper.freeze.txt`) 和 sherpa-onnx.freeze.txt (`<SCRATCH_DIR>/round25/asr-eval/install-size/sherpa-onnx.freeze.txt`)。部署/再分发时还应检查传递依赖及模型署名义务。

独立环境从已有 uv 缓存离线创建和锁定的命令：

```bash
cd ~/claude-scratch/round25/asr-eval
export UV_CACHE_DIR="$PWD/uv-cache"
export UV_PYTHON_INSTALL_DIR="$PWD/uv-python"
ASR_EVAL_PYTHON="$UV_PYTHON_INSTALL_DIR/cpython-3.11-linux-x86_64-gnu/bin/python3.11"
uv --offline venv --python "$ASR_EVAL_PYTHON" install-size/faster-whisper/.venv
uv --offline pip install --python install-size/faster-whisper/.venv/bin/python "faster-whisper==1.2.1"
uv --offline pip freeze --python install-size/faster-whisper/.venv/bin/python
uv --offline venv --python "$ASR_EVAL_PYTHON" install-size/sherpa-onnx/.venv
uv --offline pip install --python install-size/sherpa-onnx/.venv/bin/python "sherpa-onnx==2.0.1" "numpy==2.4.6" "soundfile==0.14.0"
uv --offline pip freeze --python install-size/sherpa-onnx/.venv/bin/python
du -sb install-size/faster-whisper/.venv install-size/sherpa-onnx/.venv
```

官方来源：

- [Systran small.en 模型卡与文件](https://huggingface.co/Systran/faster-whisper-small.en)：模型标记 MIT，仓库含 CTranslate2 格式的 Whisper small.en。
- [H2O.ai faster-whisper large-v3-turbo 模型卡](https://huggingface.co/h2oai/faster-whisper-large-v3-turbo)：模型标记 MIT，说明权重以 FP16 保存，可由 CTranslate2 `compute_type` 改变加载类型。本次以 CPU `int8` 加载。
- [OpenAI Whisper large-v3-turbo 模型卡](https://huggingface.co/openai/whisper-large-v3-turbo)：列有 99 种语言；本轮使用的 CTranslate2 调用固定 `language="en"`，未评估其他语言。
- [NVIDIA Parakeet TDT 0.6B v2 模型卡](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v2)：标记 CC BY 4.0、只支持英语，并描述词级时间戳能力。
- [K2 Sherpa 的 Parakeet TDT v2 转换与下载说明](https://k2-fsa.github.io/sherpa/onnx/pretrained_models/offline-transducer/nemo-transducer-models.html)：确认 int8 ONNX 模型来自 NVIDIA 模型。
- [faster-whisper 许可证](https://github.com/SYSTRAN/faster-whisper/blob/master/LICENSE)、[CTranslate2 项目](https://github.com/OpenNMT/CTranslate2)（MIT）、[sherpa-onnx 许可证](https://github.com/k2-fsa/sherpa-onnx/blob/master/LICENSE)（Apache 2.0）。
- [Sherpa Silero VAD 默认配置](https://github.com/k2-fsa/sherpa-onnx/blob/master/sherpa-onnx/csrc/silero-vad-model-config.h)：`max_speech_duration` 为 20 秒。这里只用于说明实验窗长的参考来源。

## 复现环境和产物

- 独立环境位于 `~/claude-scratch/round25/asr-eval/`，没有安装项目依赖。
- Python 3.11.16；faster-whisper 1.2.1、CTranslate2 4.8.4、sherpa-onnx 2.0.1、ONNX Runtime 1.31.1。完整版本清单由该虚拟环境的 uv 安装状态管理；入口脚本为 `run-eval.py`。
- 模型快照：`Systran/faster-whisper-small.en` revision `d1d751a5f8271d482d14ca55d9e2deeebbae577f`；`h2oai/faster-whisper-large-v3-turbo` revision `0d50161d23807098c6b7ed53bbb70c7ce02702b9`；K2 Parakeet int8 release archive SHA-256 `157c157bc51155e03e37d2466522a3a737dd9c72bb25f36eb18912964161e1ad`。
- Whisper 权重 SHA-256：small.en `model.bin` `62b2a45b05ee59acb4a5341b33ee35e041395d378d418a18acfe4c9e768ee37a`；large-v3-turbo `model.bin` `e76620f83d5f5b69efd3d87e3dc180c1bd21df9fbebacfd4335e5e1efcc018da`。
- 数据、模型、推理结果和日志均在上述 scratch 目录。主结果 JSON：`results/faster-whisper-small-en-clean.json`、`results/faster-whisper-large-v3-turbo.json`、`results/parakeet-tdt-0.6b-v2-int8-final.json`。
- 全程未调用真实 API、未读取或复制 secrets、未连接应用真实数据目录。

当前隔离 venv 内重跑推理及离线重算分数的命令：

```bash
cd ~/claude-scratch/round25/asr-eval
export OMP_NUM_THREADS=8 OPENBLAS_NUM_THREADS=8 MKL_NUM_THREADS=8 HF_HUB_OFFLINE=1
.venv/bin/python run-eval.py faster-whisper --model models/faster-whisper-small-en --output results/faster-whisper-small-en-rerun.json
.venv/bin/python run-eval.py faster-whisper --model models/faster-whisper-large-v3-turbo --output results/faster-whisper-large-v3-turbo-rerun.json
.venv/bin/python run-eval.py parakeet --model models/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8 --output results/parakeet-rerun.json
.venv/bin/python score-results.py
```

`score-results.py` 不加载模型；它读取结果 JSON、人工参考和 R24 对齐文件，复算完整转写 WER、时间戳词流 WER、两者差异及句界统计。可将某个结果路径作为参数传入只重算该候选。

## 接入建议（未实现）

可在后端 worker 中新增显式的本地 ASR 任务适配器，模型单独下载/缓存到应用数据目录；用任务进度显示模型加载、转写、后续对齐阶段，取消时终止当前子进程。默认 CPU 线程使用 `min(8, floor(逻辑核数 / 2))`，允许用户覆盖，并限制同时运行的 ASR 任务数，避免多个推理会话叠加占满 CPU。

第一版建议接入 small.en，识别英文后复用已有切句/时间对齐流程；翻译仍由现有翻译步骤处理。保留 large-v3-turbo 作为以后可选的质量配置。若后续试 Parakeet，应先正式实现有进度与取消的分块器，确认每种分块边界的词错误和句尾时差，并履行模型 CC BY 4.0 署名要求。
