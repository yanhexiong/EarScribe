# 2026-10-18 第二轮后端验收：P1–P4

本轮**未通过整体验收**。P1/P2 的后端实现与本地帧回放已验证；真实视觉服务持续返回 HTTP 522，整片和留出集都没有得到可评分输出。P3 两个本地模型已在上一轮干净 API 前缀上运行，但未形成可评分句子的共识参考。没有改前端、UI 测试或 AGENTS.md，没有写入用户数据目录。

用户本轮明确授权真实服务。只读复制 secrets 到临时运行目录，运行结束删除副本；报告、日志、调用账本不保存凭据、URL 或请求正文。下面的调用量仅统计本轮，**不包含上一轮的 1,483 图 / 212 请求**。

## P1 批次重试：实现有证据，全片验收失败

已实现：每批初次请求后最多 4 次重试，2/4/8/16 秒指数退避加 ±20% 抖动，Retry-After 为等待下限。结构/编号错误重试一次；401/403、配置错误立即失败；取消停止等待和后续请求。一个批次最终失败会取消并等待其他并发请求退出，避免后台继续消费调用量。重试预算耗尽后不再被整任务重试放大。

英文数组里的中文逐行转入中文字幕，中文数组里的非中文逐行丢弃并记录 warning；结构或帧编号不正确仍拒绝整批。原始请求和模型输出不写进调用账本。

| 指标 | 上一轮 | 本轮第 1 次整片任务 |
| --- | --- | --- |
| 完整跑通 590.557 秒 | 0/3 | 0/1 |
| 最远保留采样时间 | 157.75 秒 | 0，首批均未成功 |
| 实际发送图片 / HTTP 请求 | 见上一轮报告，非本轮预算 | 72 / 9 |
| 重试等待事件 / 真正重发请求 | 没有批内重试 | 8 / 7（另一次等待随任务取消） |
| HTTP 状态 | 有网络断连和返回结构错误 | 9 次全部 522 |
| 服务端 Retry-After | — | 每次 120 秒，已遵守 |
| 任务墙钟（不含导入准备） | 不作同条件速度比较 | 671.289 秒 |
| 最终状态 | 失败 | 失败，两个已启动批次都未完成 |

本轮是一次持续上游故障，不能将 0 秒输出解释为算法质量退化，也不能将“已重试”解释为“长视频已跑通”。重试回调在等待前记账，因此 8 次等待事件不等于 8 次重发：2 次初始请求 + 7 次真正重发 = 9 次请求。第一个批次耗尽预算后终止任务；另一个批次随任务退出，其余批次没有启动。仍未满足“最终失败批数 0”。**整片预算使用 1/4，还剩 3 次；未在持续 522 时反复启动整片。**

证据：`test-results/real-api-20261018/full-round1/{plan,calls,failure,keyframes-calibration}.json`。临时目录已删除。后续脚本还会在调用前写入 `recognition-plan.json`，明确本地选择后的图片数和基础请求数；失败报告保留阶段计数和选择耗时。

## P2 本地变化检测：候选发送量下降 78.54%

使用公开的图像处理方法：JPEG 解码、灰度亮度、描边亮字掩码、面积缩小、3×3 膨胀后比较未覆盖文字像素。没有检测到描边文字时比较灰度差异，避免直接把彩色/无描边文字当作空帧。与最近接受的关键帧比较，阈值 0.03；每一个原始 250 ms 时间点仍保留，只复用识别结果。

| 真实本地指标 | 数值 |
| --- | ---: |
| 原始 4 fps 采样帧 | 2,363 |
| 实际导入转码后的关键帧 | 507 |
| 基础请求上限（每批 8 图，未计精确字节缓存） | 64 |
| 候选图片下降 | 78.54% |
| 取帧耗时 | 59.668 秒 |
| 变化检测与关键帧保存 | 19.571 秒 |
| 旧原始前缀样本 / 英文变化次数 | 632 / 81 |
| 前缀漏检变化 / 复用文字差异 | 0 / 0 帧 |
| 前缀相对于 4 fps 基线的变化时间误差 | 0 ms |
| 原 14 帧参考映射到关键帧后的目视英文一致 | 14/14，含 3 个无字幕画面 |

这里的 0 ms 是**相对于已有采样序列**，不是字幕真实出现时间的亚帧准确率；0 差异是复用旧识别文字的回放，**不是新 API 的准确率**。14 帧目视复核也不替代全片所有换字幕位置的检查。

未再次转码的校准输入为 518 帧（减少 78.08%），实际 `attachVideo` 再次转码后为 507 帧；最终计数以实际任务为准。阈值探索中 0.20 已在前缀漏掉 154 秒的变化，因此保留更谨慎的 0.03，而非追求最少图片。阈值目前只在这份公开素材上校准，不能声称覆盖所有字幕样式或中文单独变化。

本轮实际失败调用是 72 图，不应拿它计算完整任务节省率。并发 2 的稳定性、完整任务耗时、完整新文本与旧全量文本一致性仍未验证，**生产默认继续串行**。本轮没有充分证据调整为 2 或 3。

生产接入：`keyframes` 与 `frames` 分别显示检测采样帧和识别关键帧的进度；关键帧计划可恢复，已识别批次仍保存展开后的全部采样时间点。交接 **FE-15**，新增可选 `SubtitleOcrTaskOutput.keyframes` 仅为选择统计，不代表请求次数或质量。

## P3 独立定位：实际运行，但共识覆盖不达标

整片 API 未产出新文稿，因此使用上一轮已保存的 `prefix-patched-frames.json`：0–157.75 秒、30 句、381 个源词，包含真实 v3 复测替换的 8 帧。不是新整片结果，也不是人工真值。

使用开源工具：

- faster-whisper 1.2.1 / CTranslate2 4.8.3，large-v3，GPU FP16。stable-ts 2.19.1 对**已知文本**提取词时间，避免把自由 ASR 的错字当参考文本。
- TorchAudio 2.8.0 的 MMS_FA，GPU float32 声学前向，CPU CTC 强制对齐。CUDA forced_align 预检发生 illegal memory access，CPU 动态规划可以运行；全 CPU 前向也已实际预检。2.9 移除了这一 API，依赖成对固定为 torch/torchaudio 2.8。
- 20 秒字幕锚定分组，音频两端加 1 秒上下文；两个模型使用相同已知文本，数字通过 num2words 标准化。数字读法可能有歧义，这是共同输入限制。
- Echogarden DTW 沿用已保存的同一前缀真实结果。stock DTW-RA 下载 base.en 时网络连接超时，随后实际运行了 Echogarden 的识别辅助 DTW 算法，输入已有 Whisper 词时间，不调用云服务；它不是 stock base.en 识别运行的成功记录。

| 前缀实测指标 | 结果 |
| --- | ---: |
| DTW 原词时间未匹配 | 6/381（上一轮已保存） |
| Whisper FP16 无完整有效词时间 | 4/381 |
| MMS 无完整有效词时间 | 0/381 |
| 两模型可比较词 | 377 |
| 起点、终点均相差 ≤80 ms 的词 | 2/381 |
| 首词和尾词都可信的句子 | **0/30**，目标至少 100 |
| 两模型边界差异中位数 / P95 | 185 / 670 ms |
| Whisper FP16 加载 / 总墙钟 | 5.457 / 6.228 秒 |
| MMS GPU 加载 / 总墙钟 | 5.042 / 5.864 秒 |
| 识别辅助 DTW 总墙钟，不含生成 Whisper 词时间 | 3.756 秒 |

另测 INT8-FP16 与 FP16 都只有 2 个共识词；启用 stable-ts 静音抑制和概率细化后为 40 个共识词，仍是 **0 个共识句子**。没有通过整体平移时间或放宽 80 ms 阈值来制造参考覆盖。MMS CPU 的前三句预检总墙钟 5.918 秒，加载 4.028 秒；这不等于整片 CPU 性能。

评分脚本已生成逐词差异和各方法句段范围；首截断定义严格为 start > reference +30 ms，尾截断为 end < reference −30 ms。由于没有合格的句级参考，DTW、识别辅助 DTW、MMS、字幕时间加保护的**截断数、中位误差、P95 均为 null（无法测定）**，不是零。MMS 提供全部词时间不能证明其准确，也不能以此证明生产回退比例 <10%。

因此**没有选择新的默认生产对齐器，P3 未通过**。还需完整干净文稿和充分的独立参考覆盖。即使未来形成共识，用 MMS 评价包含 MMS 的共识仍有选择偏差，报告已明确标注。

证据：`test-results/real-api-20261018/alignment-prefix/` 保存两个模型、细化对照、识别辅助 DTW、381 词差异和评分 JSON；不提交音频或模型。没有再提交空的人工标注清单。

## P4 留出集：参考已建，真实调用未取得结果

留出视频为官方 LinusTechTips 账号（uid 12434430）的 [BV1M5miBiEQd](https://www.bilibili.com/video/BV1M5miBiEQd/)，《2025年 拨号上网体验有多烂？》，921.663 秒。逐帧目视录入 `scripts/fixtures/BV1M5miBiEQd-ocr.json`：14 帧，12 个有英文字幕、2 个无字幕；含网页背景、黑底嵌套视频和片尾商店字样。

它的主题、背景和视频来源与主样本不同，但主要仍是中文在上、英文在下的排版，**不能作为不同字幕上下顺序的泛化证据**。

| v3 视觉 API 指标 | 主样本上一轮 | 本轮留出集 |
| --- | ---: | --- |
| 有字幕帧完整匹配 | 11/11 | 无法测定 |
| WER | 0/113 | 无法测定 |
| 无字幕帧误报 | 0/3 | 无法测定 |
| 本轮实际图片 / 请求 | 本轮未重跑 | 7 / 1，HTTP 522 |

运行前计划 14 图 / 2 请求（每批 7）；首批失败，第二批未发送。没有输出用于比较的英文，不能说 v3 在留出集表现差或好，也不能说过拟合风险已消除。v3 中针对上下行的提示词尚未经过留出验收，本轮未做未经验证的提示词替换。证据：`test-results/real-api-20261018/holdout-v3/calls.json`。

## 重现入口

原 14 帧或留出集的真实调用需要显式 `--yes`，不带它只打印计划、不读配置：

```bash
pnpm exec tsx scripts/audit-subtitle-ocr-api.ts --video VIDEO.mp4 \
  --references scripts/fixtures/BV1M5miBiEQd-ocr.json \
  --batch-size 7 --output test-results/holdout-new-run --yes

pnpm exec tsx scripts/audit-subtitle-ocr-full.ts --video VIDEO.mp4 --audio AUDIO.m4a \
  --concurrency 2 --output test-results/full-new-run --yes
```

本地帧检测不调用 API：

```bash
pnpm exec tsx scripts/prepare-keyframe-calibration.ts --video PREPARED.mp4 --output /tmp/crops
pnpm exec tsx scripts/audit-keyframe-selection.ts --crops /tmp/crops \
  --baseline PREVIOUS_FRAMES.json --output /tmp/keyframes.json
```

对齐审计使用独立 Python 环境，依赖在 `scripts/requirements-alignment-audit.txt`。先将公开音轨转成 16 kHz 单声道 WAV，再运行：

```bash
pnpm exec tsx scripts/prepare-alignment-consensus.ts --frames FRAMES.json \
  --duration 590557 --output /tmp/transcript.json
python scripts/audit-independent-alignment.py --audio AUDIO.wav --transcript /tmp/transcript.json \
  --engine whisper --model /path/to/faster-whisper-large-v3 --device cuda:0 --output /tmp/whisper.json
python scripts/audit-independent-alignment.py --audio AUDIO.wav --transcript /tmp/transcript.json \
  --engine mms --model /path/to/mms-fa.pt --device cpu --output /tmp/mms.json
python scripts/score-alignment-consensus.py --transcript /tmp/transcript.json \
  --whisper /tmp/whisper.json --mms /tmp/mms.json --output /tmp/consensus.json
```

模型来自 [Systran faster-whisper](https://github.com/SYSTRAN/faster-whisper)、[TorchAudio MMS 强制对齐教程](https://docs.pytorch.org/audio/2.8/tutorials/ctc_forced_alignment_api_tutorial.html)；已知文本和概率细化使用 [stable-ts](https://github.com/jianfch/stable-ts)。不需要也不会读取应用密钥。共识脚本对空参考输出 null，不能误报“0 次截断”。

## 本轮调用与未达标项

真实调用合计 **79 张图片 / 10 次请求，全部 HTTP 522**；其中整片 72/9、留出集 7/1，重试事件共 8 次。没有额外云 ASR、翻译调用。没有形成全片英文/中文译文/需试听句数，不能报告这几个产物的质量。

P1 全片成功、P2 全片新输出一致性与端到端耗时、P3 至少 100 句共识及截断指标、P4 留出 WER 均未达标。远程部分依赖上游视觉服务恢复；P3 还需解决独立时间戳差异。实现和测试进展不能抵消这些未完成的验收项。
