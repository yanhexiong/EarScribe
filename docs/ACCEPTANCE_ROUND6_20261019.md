# 第六轮：BASE 长尾、跳词与内存实测

日期：2026-10-19。**本轮没有通过默认准入，不接入 worker。** 主视频的首词截断减少，但新增尾词截断、P95 和回退率退化；调参视频的改善没有迁移到主视频。实验工具、两视频逐句数值和失败原因已保存，不能把实现了 wildcard/skip 写成对齐问题已解决。

只改 scripts 和 docs，未改 apps/web、tests/e2e、用户配置或 AGENTS.md。视觉 API、ASR API、翻译 API均为 **0 请求 / 0 图片**。公开模型和公开音频在临时目录运行，原轨用于所有 BASE 候选；Demucs/MMS/VAD 只用于独立参考准备。

## 1. 冻结输入与评分口径

| 数据集                       | 用途           | 文稿句数 | MMS 可定位句 | VAD 验证句首 / 句尾 | 至少一端已验证的句子 |
| ---------------------------- | -------------- | -------: | -----------: | ------------------: | -------------------: |
| BV1ceYR65ERT，590.613 s 音轨 | 未调参主测试集 |      143 |          143 |             50 / 10 |                   56 |
| BV1M5miBiEQd，921.664 s 音轨 | 调参集         |      256 |          256 |              51 / 7 |                   57 |

主视频沿用第四/第五轮原文、MMS 人声时间及 VAD 验证，不清洗、删句、重选端点或平移参考。调参视频补下载真实公开音轨，在 4090 上运行 htdemucs、人声 MMS、Silero VAD 后冻结参考，再运行 BASE 参数比较。MMS 人声对齐实测 11.621 s，非客户端候选耗时。

VAD 验证条件仍为 MMS 与最近 VAD 起/止相差 ≤80 ms。主指标对 VAD 评分，辅助指标对所有 MMS 可定位句评分；**该选择仍受 MMS 影响，并非人工真值，也不能证明重复 OCR 文稿的每次出现都有唯一真实音频。** 两组均完整保留，不只报告有利子集。

播放使用实际生产函数 `deriveSegmentTimings`：首词前 80 ms、尾词后 120 ms，相邻共享最多 250 ms。核心范围本身已严重冲突时仍标待校对。首词截断为播放起点晚于参考 >30 ms；尾词截断为播放终点早于参考 >30 ms。误差统计是绝对误差，合并中位/P95 与逐端 P95 分别列出。回退句没有从误差统计中删除。

## 2. 长尾逐句分析

[长尾明细](ALIGNMENT_ROUND6_LONG_TAIL.md)列出了第五轮所有 6 个已验证大误差端点和辅助参考的全部 36 个大误差句，包括原始/播放 BASE 边界、MMS/VAD 边界、误差、文本定位及原因。完整文字和独立 ASR 上下文在本地 `test-results/real-alignment-round6/long-tail.json`；提交的 fixture 保留数值和短片段，不提交媒体或整片文稿。

| 归类                           | 已验证错误端点 | 辅助错误句 |
| ------------------------------ | -------------: | ---------: |
| 重复/损坏文稿                  |              2 |         22 |
| 邻句重复引起的传播（关联推断） |              3 |          9 |
| 音频有语音、文稿遗漏           |              1 |          1 |
| 未说出的背景词                 |              0 |          1 |
| 声学边界差异，细因尚未证实     |              0 |          2 |
| 保护余量使误差越过 300 ms      |              0 |          1 |

数字/缩写已有读音归一化，未证实独立的字母表缺字案例；没有将未确定原因一律归因于音乐。判因依据为固定 OCR、上一轮独立原轨 ASR 和模型时间，不声称人工逐句试听。

另一个需要纠正的前提：之前 MMS 的输出含 star 列，但其目标序列没有 `*`，因此没有实际使用 wildcard 路径。官方示例需要同时把 star 加入目标才能吸收无转写内容。BASE 本轮确实在图中允许 wildcard，不以模型是否带 star 列判断是否启用。[Torchaudio 官方 CTC/star 示例](https://docs.pytorch.org/audio/2.8/tutorials/ctc_forced_alignment_api_tutorial.html)

## 3. 实现与参数选择

实验实现位于 `ctc_checkpoint.py` / `ctc_numba.py`：

- CTC 的 blank、保持、前进和重复字母规则沿用标准拓扑。句间/词边界可吸收未写出的语音：gap emission 取 blank 与最高非 blank、非 `|` 字符分数减惩罚值的较大者；词内不能随意跨字符。
- 加入整词 epsilon skip，可以连续跳词；不能只跳一个词的一半。原词保留 `skipped` 和原索引，没有从文稿删除。跳过任一词必需试听；跳过首/尾词或整句则计回退，不能用剩余一个词冒充完整定位。
- 神经推理使用 20 s 主块、两边各 1 s 上下文，按 320 样本步长拼接；CTC 仍对整条 emission 全局解码。每 256 帧存检查点，回溯时重算一块，避免保留完整“帧×状态”矩阵。
- NumPy 是可检查的实现，Numba 编译同一递推降低 CPU 开销。运行环境无 Torch/Torchaudio；新增 Numba/llvmlite 依赖，首次 JIT 时间计入冷启动。

只在 BV1M5miBiEQd 搜索 star `{0.5,1,2}` × skip `{8,16,32}`；词间额外 star 惩罚固定 1.5。事先记录排序为“截断总数→较大的逐端 P95→回退数”，得到 **star=2、skip=32**。参数和参考 hash 在 `scripts/fixtures/round6-ctc-acceptance.json` 中；观察主视频后没有追加参数搜索。

| star / skip | 调参集首/尾截断 | 合并 P95 ms | 回退句 |
| ----------- | --------------: | ----------: | -----: |
| 0.5 / 8     |           6 / 1 |        1316 |     81 |
| 0.5 / 16    |           5 / 0 |        1280 |     67 |
| 0.5 / 32    |           5 / 0 |         568 |     50 |
| 1 / 8       |           6 / 1 |        1316 |     80 |
| 1 / 16      |           5 / 0 |         568 |     65 |
| 1 / 32      |           5 / 0 |         568 |     49 |
| 2 / 8       |           6 / 1 |         935 |     75 |
| 2 / 16      |           5 / 0 |         568 |     63 |
| **2 / 32**  |       **5 / 0** |     **568** | **48** |

这个选择规则选出的是实验候选，不意味着满足准入。所有候选的回退都过多。主视频冻结结果出来后，另用同一 2/32 做 star-only、skip-only 消融，只判断影响来源，没有重新挑参数。

## 4. 两视频真实质量对比

以下均已应用相同播放范围规则。首/尾截断是数量；中位/P95 为起止合并绝对误差，单位 ms。

| 数据集 / 方案         | VAD 首/尾截断 |  VAD 中位/P95 | MMS 辅助首/尾截断 |   MMS 中位/P95 |               回退 |
| --------------------- | ------------: | ------------: | ----------------: | -------------: | -----------------: |
| 主片，原 BASE int8    |         5 / 0 |     76 / 1584 |           23 / 12 |     100 / 1780 |              0/143 |
| 主片，仅 star=2       |         5 / 0 |     76 / 1584 |           23 / 12 |     100 / 1780 |              0/143 |
| 主片，仅 skip=32      |         3 / 2 |     76 / 2052 |           17 / 36 |     100 / 5020 |             38/143 |
| **主片，star+skip**   |     **3 / 2** | **76 / 2052** |       **17 / 36** | **100 / 4720** | **37/143，25.87%** |
| 调参片，原 BASE int8  |         6 / 0 |     68 / 1100 |           32 / 30 |     100 / 1580 |              0/256 |
| 调参片，仅 star=2     |         6 / 0 |     68 / 1100 |           33 / 27 |     100 / 1560 |              0/256 |
| 调参片，仅 skip=32    |         5 / 0 |      64 / 568 |           29 / 41 |     100 / 1780 |             46/256 |
| **调参片，star+skip** |     **5 / 0** |  **64 / 568** |       **30 / 41** | **100 / 1780** | **48/256，18.75%** |

逐端不能被合并 P95 掩盖：主片句首 P95 **1584→2052 ms**、句尾 **1596→9864 ms**；调参片句首 **1100→568 ms**、句尾 **36→36 ms**。主片只有 10 个已验证句尾，因此该 P95 是很小样本上的极端误差。

star+skip 跳过主片 **328/1968** 个源词、调参片 **364/3018** 个源词；两片 star 分别吸收 126/29530、257/46082 帧。不能把这些全部称为“删掉了未说出的词”：过度跳词已经造成新错误。仅 star 没有解决主片长尾，退化主要随 skip 出现。

主片的典型变化（0 基句号，误差对 VAD）：

| 句/端点  |  旧误差 ms | 新误差 ms | 新结果说明                                             |
| -------- | ---------: | --------: | ------------------------------------------------------ |
| 29 / 尾  |      +1596 |     -9864 | 重复句几乎全跳，只剩一个短词；标记回退，仍如实计入错误 |
| 32 / 首  |      +2848 |     -2052 | 短语定位转到更早一次；没有跳词，高后验未发现错位       |
| 34 / 首  |      +1584 |       -56 | 邻句传播减轻                                           |
| 35 / 首  |       +420 |       -80 | 开头改善，但句内有跳词，仍需试听                       |
| 47 / 首  | 未超过 300 |     +3173 | 损坏文稿整句跳过，回退范围再被编辑规则约束；新增错误   |
| 89 / 尾  |       +832 |       -88 | 大误差减少，但末词被跳过，新增 >30 ms 尾截断           |
| 129 / 首 |      +1860 |     +6620 | 重复段大量跳词，定位到后一次；已标回退                 |

这说明单个固定整词代价无法可靠区分“没说出的 OCR 词”和“应当保留但声学分数低的词”。下一步需要验证局部词序/重复出现的归属约束；本轮没有把参考 MMS 时间喂回解码器来消掉这些错误。

## 5. 逐句置信度与试听标记

每句输出 `confidence`、`boundaryPosterior`、`starFraction`、`dtwDisagreementMs`、`skippedWordIndexes`，以及 `needsListeningReview`。当前这些是**实验 JSON 字段**，不是已上线契约。

分数为 `min(首尾词平均后验的较小值, exp(-2×star比例), exp(-DTW最大边界分歧/1500))`，不解释为正确率。任意跳词或回退强制复核；其余使用低分阈值。只在调参集，以“召回≥90%下误标已验证句最少，再使总复核数最少”选阈值，结果是 **0**：三个大错误已经由跳词/回退捕获，连续分数没有增加召回。该规则原样应用主片，没有事后抬高阈值掩盖漏报。

| 数据集         | >300 ms 错误端点 |         召回 | 已验证句误标 | 被标记但未验证的句 |   总待试听 |
| -------------- | ---------------: | -----------: | -----------: | -----------------: | ---------: |
| 调参片         |                3 |    3/3，100% |            0 |                 55 |     58/256 |
| **未调参主片** |            **4** | **3/4，75%** |        **9** |             **38** | **50/143** |

“误标”仅指该句已验证的端点没有 >300 ms 误差，不证明它的另一个未验证端点正确。未验证的 55/38 句不能计为误标或正确标记。MMS 全句辅助口径：主片 53 个错误句召回 38（71.70%），误标 12；调参片 74 个错误句召回 51（68.92%），误标 7。

主片漏报为句 32：boundaryPosterior=0.994、DTW 分歧 470 ms、综合分数 0.731，仍早了约 2.05 s。**模型后验高且另一对齐器接近，不足以证明定位正确。** 本轮未达到用户允许放宽 P95 所要求的主片 ≥90% 错误端点召回。

## 6. 耗时、内存和分块一致性

环境：Linux、EPYC 7663；ONNX CPU 4 线程、CTC NumPy/Numba；原轨，不使用 GPU 或 Demucs。表中不含模型下载、音频下载/转码，包含模型加载和冷 JIT。输入音轨已为 16 kHz 单声道。MMS/VAD 参考准备不计入候选生产时间。

模型保持第五轮版本：fp32 **377.818 MB**；int8 **122.386 MB**（122386484 bytes，SHA256 `9227cd180d8b20d1691797503ed65d9ea72887f9ed6f8bd45c045746b6d7bb00`）。运行环境实际检查 `torch`、`torchaudio` 均不存在。

| 实测流程                   | ONNX 推理 s | DTW 辅助 s | CTC 解码 s | 总墙钟 s |             峰值 MiB |
| -------------------------- | ----------: | ---------: | ---------: | -------: | -------------------: |
| 第五轮主片 BASE            |      29.510 |         无 |      8.117 |   38.844 | 1687.7，单进程高水位 |
| 本轮主片，首次完整冷启动   |      43.956 |     11.860 |      6.944 |   62.761 |   1061.1，进程树采样 |
| 本轮主片，分阶段内存复测   |      43.199 |     11.909 |      6.969 |   62.086 |   1049.5，进程树采样 |
| 本轮调参片，完整 921.664 s |      66.642 |     15.485 |     13.718 |   95.858 |   1369.0，进程树采样 |

主片复测各阶段进程树峰值：推理 **515.0 MiB**、DTW **1049.5 MiB**、CTC **221.2 MiB**。独立推理进程高水位主片约 **499.8 MiB**、调参片 **522.8 MiB**。阶段顺序执行，不把各阶段内存相加；总峰值每 20 ms 采样，推理/解码另保存操作系统高水位用于保守核对。

内存优化是关闭 ORT CPU arena、prepacking、memory reuse，配合 Linux `malloc_trim` 和 `MALLOC_ARENA_MAX=2`；在调参音频短段上确定配置。其代价是推理慢于第五轮。设置语义参照 [ORT 配置键](https://github.com/microsoft/onnxruntime/blob/main/include/onnxruntime/core/session/onnxruntime_session_options_config_keys.h)及[会话内存选项](https://github.com/microsoft/onnxruntime/blob/main/onnxruntime/core/framework/session_options.h)。Linux allocator 的结果不能直接当作 Windows/macOS 的保证。

CTC 推理和解码两阶段实测墙钟相加约 50.9 s，低于 60 s；但这是**删去 DTW 阶段的成本分解，不是当前完整方案的端到端验收**。实际分数仍包含 DTW 特征，完整方案耗时和内存均未达标。阈值恰好为 0 也不能把昂贵阶段从记录中悄悄扣掉。

分块一致性：两视频关闭 prepacking/reuse 后与原保存 emission 最大差异 **0**、逐帧 argmax 差异 **0**；无 star/skip 的检查点 CTC 与第五轮完整回溯矩阵 **0/143** 句边界差异；调参片 NumPy→Numba 的 **256 句范围、3018 词结果、256 条置信度均无差异**。

这里的“整轨”指全局 CTC。第五轮神经前向本来也是 20+1 s，不能宣称本轮比较过“590 秒一次神经前向”和“20 秒神经分块”。本轮比较的是相同分块 emission 上的全矩阵回溯与低内存检查点回溯；未运行 590 秒单次注意力前向，也没有把它记作零差异。

## 7. 准入决定与前端交接

| 门槛                         | 本轮主片结果           | 判断   |
| ---------------------------- | ---------------------- | ------ |
| 已验证首/尾截断均 0          | 3 / 2                  | 未通过 |
| 起止 P95 ≤300 ms             | 2052 / 9864 ms         | 未通过 |
| 回退 <10%                    | 37/143，25.87%         | 未通过 |
| int8 ≤150 MB                 | 122.386 MB             | 通过   |
| 约 10 分钟、4线程 ≤60 s      | 完整流程 62.1–62.8 s   | 未通过 |
| 峰值 ≤600 MiB                | 完整流程 1049–1061 MiB | 未通过 |
| 仅 P95 不足时，标记召回 ≥90% | 75%，且其他门槛也不足  | 不适用 |

**保留原 DTW 默认，实验 CTC 不接入生产。** 因未准入，没有新增客户端下载、自动安装或下载失败回退代码；没有用 mock 下载测试替代真实准入。FE-21 记录实验置信度字段及限制，前端不应提供尚不存在的引擎切换/API。FE-19 的独立播放范围继续有效。

## 8. 复现、产物与验证

- 长尾逐句：`scripts/audit-alignment-long-tail.py`、`scripts/fixtures/round6-long-tail.json`。
- 数值归档：`scripts/fixtures/round6-ctc-acceptance.json`，含两视频冻结参考、逐句范围/置信度/标记、完整参数网格、模型信息和实测资源，不含媒体、整片原文或密钥。
- 本地详细产物：`test-results/real-alignment-round6/`；模型、音轨、emission、运行日志：`/tmp/listening-acceptance-round6/` 和第五轮临时模型目录。临时目录不是仓库随附资源。

在仓库根目录，使用固定依赖和现有公开模型产物：

```bash
source ~/.nvm/nvm.sh
# 新环境安装：python3 -m venv /tmp/listening-ctc-audit
# /tmp/listening-ctc-audit/bin/pip install -r scripts/requirements-ctc-robust.txt
CTC_PY=/tmp/listening-ctc-onnx-round5/bin/python

# 首次导出模型见 scripts/export-english-ctc.py 和第五轮报告；推理环境不需 Torch。
$CTC_PY scripts/run-ctc-robust-pipeline.py \
  --audio /tmp/listening-acceptance-round3/vocals/original.wav \
  --model /tmp/listening-acceptance-round5/base/english-ctc.int8.onnx \
  --metadata /tmp/listening-acceptance-round5/base/metadata.json \
  --transcript /tmp/listening-acceptance-round4/production-transcript.json \
  --parameters test-results/real-alignment-round6/frozen-parameters.json \
  --output /tmp/listening-ctc-reproduction

# 保存参数也可从已提交 fixture 的 selection 字段取出；禁止在主片重新选参。
pnpm exec tsx scripts/audit-playback-ranges.ts \
  test-results/real-api-round4/global-comparison.json \
  /tmp/listening-acceptance-round4/production-transcript.json \
  /tmp/listening-ctc-candidates.json /tmp/listening-ctc-reproduction/result.json
$CTC_PY scripts/score-playback-alignment.py \
  --reference test-results/real-api-round4/global-comparison.json \
  --candidates /tmp/listening-ctc-candidates.json --output /tmp/listening-ctc-scores.json
$CTC_PY scripts/calibrate-ctc-confidence.py \
  --reference test-results/real-api-round4/global-comparison.json \
  --candidates /tmp/listening-ctc-candidates.json --name result --threshold 0 \
  --output /tmp/listening-ctc-confidence.json
```

调参参考入口依次为 `prepare-vocal-alignment.py` → `audit-mms-global.py` → `freeze-mms-vad-reference.py`；选参入口 `select-ctc-calibration.py`，新参考/参数文件以独占创建方式写入，避免覆盖冻结记录。完整命令的输入需沿用归档中的文稿 hash，重新识别的文稿不能直接冒充同一组比较。

验证：8 个 Python CTC/置信度测试通过，覆盖标准路径一致、wildcard、连续整词跳过、NumPy/Numba 一致、未知端点不误计为假阳性；`pnpm check` 通过。只检查/格式化本轮改动文件。未运行全仓 Vitest、UI e2e 或视觉 API；本轮没有生产代码变更，测试通过不代表对齐验收通过。
