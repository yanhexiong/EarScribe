# PP-OCRv5 单模型双语识别评估

日期：2026-10-31。范围仅为 OCR 离线评估；未修改生产 OCR 代码，未调用云 API、secrets 或用户真实数据目录。PP-OCRv5 CH mobile 全帧候选未达替换门槛；CH server 只完成同批 32 帧屏幕文本诊断，未跑 774 帧正式质量评估。

## 结果

| 方案                          |                 英文 WER |                  中文 CER | 输出句数 | 与 R25 门槛 |
| ----------------------------- | -----------------------: | ------------------------: | -------: | ----------- |
| R25 原双模型基线              |  91 / 1710 = **5.3216%** | 441 / 2855 = **15.4466%** |      108 | 基线        |
| PP-OCRv5 CH mobile 单识别模型 | 164 / 1710 = **9.5906%** | 789 / 2855 = **27.6357%** |      111 | 不通过      |

candidate 相对精确重放基线多 73 个英文错误、348 个中文字符错误，WER 增加 4.269 个百分点，CER 增加 12.189 个百分点。英文错误为替换 28、删除 3、插入 133；中文错误为替换 143、删除 40、插入 606。这个差距远大于评估噪声，单模型不进入生产。

候选从 PP-OCRv5 CH mobile 的同一行输出英文和中文；实现时按当前 `classifyOcrLines` 规则分类，任何含汉字的行标记为中文行，不作为英文主文。检查点保留了 774 张图片对应的两类模型原输出，candidate 的英文错误主要来自它用 CH 字典输出英文时的文本错分、片段和额外插入；中文错误包括较多错误字和重复行。

## 方法

输入是视频 A 的完整 545.011 秒范围，取样带为 `top=0.72, bottom=1`，裁剪图为 960×152。R25 本地 CPU 任务检查点提供 2181 个 4fps 时间位置、774 个选中关键帧和对应图像。本轮使用 R25 原始人工稿 (`<SCRATCH_DIR>/round25/asr-eval/input/manual-reference.json`) 的隔离副本，没有改写参考文本。

候选模型：RapidOCR 3.4.1、ONNX Runtime CPU、PP-OCRv5 CH mobile recognizer，SHA256 `5825fc7ebf84ae7a412be049820b4d86d77620f204a041697b0494669b1742c5`，16,631,306 字节。基线为 R25 EN PP-OCRv5 + CH PP-OCRv4，检测与方向分类保持相同配置。候选在每张图请求词框；全片 2,027 条输出行中 1,234 条返回词框。该字段保留了 production cleanup 的字幕带边缘裁剪依据。

先做的固定 32 图筛查只用于候选选型。候选单次 11.148 秒、双模型 18.962 秒；两者都得到 31/32 个有字幕的图片。筛查按截图逐张比对完整参考句，参考片段常长于该张画面实际显示文字，所以绝对样本 WER/CER（约 72%/68%）无效，不与全片阈值比较。这个小样用于确认模型同时输出两种文字，并决定继续完整 774 图评估。

之后用同一份 `samples.json` 和 `reference.json` 对 CH server 做了唯一一轮 32 帧 paired 屏幕诊断：样本包括 31 张有字幕参考的截图和 1 张空白截图。首帧分别预热后，双模型基线 16.338 秒、单 CH server 25.361 秒，server 在这轮慢约 55%；两次模型顺序测量不跨轮比较。server 输出也出现了更明显的英文空格粘连，例如基线 `Apple has finally unveiled their long rumored ... called the HomeView.`，server 为 `Apple hasfinallyunveiledtheir longrumored ... calledthe HomeView.`；在画面含界面文字的帧上，两者都读到背景界面词，server 还把 `Keep all your selection` 合并成 `Keepallyourselection`。这些是配对图上的文字差异，不是正式 WER/CER；server 没有跑全片。

全帧候选以 3 个 worker × 每 session 2 个 intra-op 线程运行，模型调用阶段墙钟测了两次：86.754 秒、98.695 秒。第一轮与前端单测争用 CPU；第二轮仍与基线 `176.879` 秒的请求墙钟存在不同计时边界和机器争用，故这两次只作为定向速度范围（86.8–98.7 秒），不能称为稳定的全任务提速。这个时间只覆盖 OCR crop 识别和 worker 启动，不含视频解码、字幕差分筛选、文本清理、声学对齐或整任务收尾。

为消除简化 scorer 中遗漏父版本译文的问题，正式质量对照分别从同一 R25 起始数据做只读 `DatabaseSync` + `VACUUM INTO`，只复制 `media/` 和 `documents/`，不复制 `secrets.json`。两个独立副本都通过真实 `JobRunner` 的 subtitle-OCR handler，分别重放基线和候选识别帧。两侧使用相同输入、keyframe plan、清理、归一化、合并、去重、词投票、分句和修订译文继承；识别调用被 mock 引擎阻断，调用数为 0。为避免重复 57 秒 CTC，任务使用字幕时间，文本不会受 CTC 影响，时间覆盖率不用于质量门槛。基线 108 句并继承 23 条用户译文，标准结果逐项与 R25 `score-transcript.py` 已报告的 WER/CER 完全一致。

正式得分由 R25 的 `score-transcript.py` (`<SCRATCH_DIR>/round23/cpu/score-transcript.py`) 计算：英文小写词序列（保留数字和撇号）；中文按 Unicode 码点去空白和 Unicode 标点，保留其他字符。结果和任务回放产物位于 `<SCRATCH_DIR>/round26/ocr/runs/runtime-{baseline,candidate}/`。

有两组中间数值明确作废：早期 32 帧尝试按最近字幕时间段给空白画面错误贴标签，baseline/candidate 分别 18.86/10.29 秒，质量结果无效；修正标签后使用上方有效 paired sample（18.962/11.148 秒）。另一版不经 `createRevision` 的轻量清理 scorer 得到 baseline 107 句、WER 5.731%/CER 30.133%，candidate 110 句、WER 9.532%/CER 36.650%；它漏掉 domain 保存修订时继承的用户译文，并且句分段比 R25 少一条。该 scorer 已从仓库删除，相关临时 JSON 不作为本结论依据。最终数字只来自真实 handler 重放及 R25 标准 scorer。

## 模型来源与量化

PP-OCRv5 CH mobile 和 CH server ONNX 文件来自 [RapidOCR v3.4.0 官方模型清单](https://github.com/RapidAI/RapidOCR/blob/v3.4.0/python/rapidocr/default_models.yaml)，下载文件的 SHA256 与清单吻合。CH server recognizer 为 84,577,022 字节（80.64 MiB），SHA256 `e09385400eaaaef34ceff54aeb7c4f0f1fe014c27fa8b9905d4709b65746562a`，保存在 `<SCRATCH_DIR>/round26/ocr/models/`。server 仅完成上述 32 帧诊断，没有全片识别或正式准确率得分。

官方模型清单没有 CH PP-OCRv5 int8 recognizer 项，RapidOCR 模型列表列出了 CH mobile/server 推理引擎支持但未列量化权重。因此没有正式可验证的 CH int8 文件，本轮不自行量化，也不把第三方英文 int8 模型当作双语候选。[RapidOCR 模型列表](https://github.com/RapidAI/RapidOCRDocs/blob/main/docs/model_list.md)说明 CH PP-OCRv5 支持中英日混合，识别模型存在 mobile 和 server 两档。

## 重放与验证

重新导出 R25 只读检查点清单：

```bash
python scripts/export-single-model-ocr-reference.py \
  --database <SCRATCH_DIR>/round25/ocr/fresh-data/listening.sqlite \
  --job-id 9a019430-3d18-4677-8113-0611aa86a2d1 \
  --output <SCRATCH_DIR>/round26/ocr/fixtures/full-manifest.json
```

下载并运行完整 candidate OCR（模型与输出仅在 scratch）：

```bash
<USER_HOME>/.cache/listening/rapidocr/bin/python scripts/run-single-model-ocr-full.py \
  --manifest <SCRATCH_DIR>/round26/ocr/fixtures/full-manifest.json \
  --model <SCRATCH_DIR>/round26/ocr/models/ch_PP-OCRv5_rec_mobile_infer.onnx \
  --output <SCRATCH_DIR>/round26/ocr/runs/mobile774-final.json \
  --workers 3 --intra-threads 2
```

下载好的 CH server 小样复现命令：

```bash
PYTHONPATH=scripts <USER_HOME>/.cache/listening/rapidocr/bin/python scripts/evaluate-single-model-ocr.py \
  --samples <SCRATCH_DIR>/round26/ocr/fixtures/samples.json \
  --reference <SCRATCH_DIR>/round26/ocr/fixtures/manual-reference.json \
  --model <SCRATCH_DIR>/round26/ocr/models/ch_PP-OCRv5_rec_server_infer.onnx \
  --model-type server \
  --output <SCRATCH_DIR>/round26/ocr/runs/server32-paired.json
```

基线与候选真实 handler 重放的隔离数据目录均由 `scripts/clone-single-model-ocr-data.mts` 从 `<SCRATCH_DIR>/round24/cpu/final-clean-data` 创建；该脚本对只读数据库执行 `VACUUM INTO`，再复制 `media/` 和 `documents/`。完整重放命令如下：

```bash
pnpm exec tsx scripts/clone-single-model-ocr-data.mts \
  <SCRATCH_DIR>/round24/cpu/final-clean-data \
  <SCRATCH_DIR>/round26/ocr/replay-baseline-data
pnpm exec tsx scripts/clone-single-model-ocr-data.mts \
  <SCRATCH_DIR>/round24/cpu/final-clean-data \
  <SCRATCH_DIR>/round26/ocr/replay-candidate-data
pnpm exec tsx scripts/replay-single-model-ocr-task.mts \
  <SCRATCH_DIR>/round26/ocr/replay-baseline-data \
  <SCRATCH_DIR>/round26/ocr/fixtures/full-manifest.json - baseline \
  <SCRATCH_DIR>/round26/ocr/runs/runtime-baseline
pnpm exec tsx scripts/replay-single-model-ocr-task.mts \
  <SCRATCH_DIR>/round26/ocr/replay-candidate-data \
  <SCRATCH_DIR>/round26/ocr/fixtures/full-manifest.json \
  <SCRATCH_DIR>/round26/ocr/runs/mobile774-final.json candidate \
  <SCRATCH_DIR>/round26/ocr/runs/runtime-candidate
python <SCRATCH_DIR>/round23/cpu/score-transcript.py \
  <SCRATCH_DIR>/round25/asr-eval/input/manual-reference.json \
  <SCRATCH_DIR>/round26/ocr/runs/runtime-baseline/hypothesis.json \
  <SCRATCH_DIR>/round26/ocr/runs/runtime-baseline-standard-score.json
python <SCRATCH_DIR>/round23/cpu/score-transcript.py \
  <SCRATCH_DIR>/round25/asr-eval/input/manual-reference.json \
  <SCRATCH_DIR>/round26/ocr/runs/runtime-candidate/hypothesis.json \
  <SCRATCH_DIR>/round26/ocr/runs/runtime-candidate-standard-score.json
```

真实任务回放 2 次、各约 9 秒，状态均为 `needs_review`、模型调用 0。

本轮 OCR 辅助单测原文：

```text
Ran 8 tests in 0.008s

OK
```

Python 文件语法检查通过。完整 `pnpm -s check`、`pnpm -s test` 和全量 Playwright 由主管在整轮验证中运行；此评估分支没有启动产品服务、修改真实数据或运行视觉服务。

## 未完成

- PP-OCRv5 CH server 没有跑 774 帧或完整 production fresh task；32 帧屏幕诊断不构成全片质量结论。
- 两次 mobile 完整 OCR 速度存在约 13.8% 波动，尚未得到干净稳定时钟；准确率已足以否决 mobile 接入。
- 没有完整候选 production fresh task，也没有复跑 CTC。因为候选在正式全片 WER/CER 门槛上明显失败，不为其重复完整整任务。
