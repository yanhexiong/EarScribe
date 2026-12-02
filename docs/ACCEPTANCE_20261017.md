# 2026-10-17 后端公开样例验收

本轮分别记录代码实现、模拟协议验证与真实工具/素材测量；不以单元测试数量代替真实识别或音轨准确率。全程使用 `/tmp/listening-acceptance-20261017` 和新建临时运行目录，没有读写用户数据，也没有调用用户配置的服务。

## A：真实音轨对齐——未达到验收条件

样例 BV1ceYR65ERT 的公开音轨由 yt-dlp 无 Cookie 独立下载，FFprobe 时长 **590,613 ms**。英文 OCR 从原视频每约 234 ms 采样，得到 2529 帧、357 条字幕、224 个句段；这是自动草稿，含背景文字与重复字幕，**不是人工校对稿**。全片运行现有 Echogarden 3.4.0 DTW，实测 **12.127 秒**；字幕合并/切句 **0.487 秒**。采样采用 `round(fps/4)`，实际约 4.28 fps；此诊断不是 C 的默认 4 fps 性能基准。

真实诊断：4032 个原文词中，2432 个有有效映射，1600 个没有有效声学定位。污染文字与重复句被强行对齐到整个音轨；例如字幕区间 75,442–76,610 ms 的句子被定位为 83,244–84,920 ms。原流程接受这种数秒偏移，并与失败时回退的字幕时间混用，造成交叉重叠。首尾词估计时间直接作播放边界，也没有保护余量。

修正：声学候选任一边界离对应字幕边界超过 1500 ms，或区间完全不相交时，保留原字幕时间并警告；有效边界增加默认前 80 / 后 120 ms 保护余量，限制在相邻不重叠区间中点。原本重叠的区间不以中点强切词音，保留并警告。可传 `boundaryPadding:{startMs,endMs}`（各 0–500 ms，0 禁用），只影响播放句段，不改原始词证据。

| 同一真实 DTW 输出上的诊断 |    修正前 |    修正后 |
| ------------------------- | --------: | --------: |
| 使用字幕时间回退的句段    | 100 / 224 | 199 / 224 |
| 存在相邻重叠的句段        |  88 / 224 |  39 / 224 |
| 首词截断 / 尾词截断       |    未测定 |    未测定 |
| 起止中位绝对误差 / P95    |    未测定 |    未测定 |

回退增多表示拒绝不可信证据，不能称为对齐准确率提高。仍有 39 段重叠，故本轮 A **未通过**；没有给出“0 截断”或“≤120/300 ms”结论。

人工真值缺口：当前执行工具没有音频听辨能力，不能独立完成“试听确定、精度 ≤50 ms”的 30 句标注。已从开头至结尾均匀选出 30 个**待标注**句段，提供 10 ms 波形包络 SVG；`manual` 时间、精度与标注者均为空，没有把字幕或模型时间假称人工真值。音乐、笑声、快速连读类别也尚未人工确认。候选及诊断位于 `test-results/acceptance-20261017/alignment/`，全部波形位于 `/tmp/listening-acceptance-20261017/alignment-after/`。已请求已有人工校准文件路径，未收到前不计算伪误差。

复现：

```bash
pnpm exec tsx scripts/audit-subtitle-alignment.ts \
  --audio /tmp/listening-acceptance-20261017/audio.m4a \
  --frames /tmp/listening-acceptance-20261017/frames.json \
  --output /tmp/listening-alignment-audit
```

人工复核候选文字/范围后，将标注文件 status 改成 `human_verified`，每条填写 manual 的 startMs/endMs/precisionMs/verifiedBy/tags；至少 30 条、精度声明不大于 50 ms。用 `--references VERIFIED.json` 评分；可加 `--alignment SAVED.json` 复用真实 DTW 输出。脚本校验原文与索引一致，逐句输出起点/终点有符号误差、首尾截断和汇总；拒绝未审核参考。

默认采样复跑补充：C 的生产 FFmpeg 链路按准确 4 fps 提取 2363 帧，得到 360 条字幕、216 句，再对同一真实音轨运行 DTW。保护前→后，相邻重叠句段 **73→4**，字幕回退 **73→183**。仍有 4 段重叠，并且大多数句子回退，不能宣称自动校准可用。该轮 30 个候选在 `test-results/acceptance-20261017/alignment-default/`，同样没有人工真值；不要将这轮与前面约 4.28 fps 的不同草稿混作同一组对照。

验证：边界保护、数秒漂移回退及既有服务端流程共 23 通过；3 跳过（两个可选本地工具测试及正在 B 修改的独立 API 测试）。这些测试只证明控制逻辑，不证明听力边界达标。

## B：字幕识别

视觉 API 的输出改为三个必填数组 englishLines/chineseLines/backgroundLines，按帧严格校验；英文含中文或中文字段不含中文会拒绝，背景字段不会进入文稿。mock 覆盖语言、背景丢弃、缺字段、重复/缺失/越界帧、非法 JSON、取消与 HTTP 错误。这只能验证协议行为，不证明模型会正确区分背景。

`scripts/audit-subtitle-ocr-api.ts --video VIDEO [--references FILE]` 默认仅打印计划：14 张图片 / 14 次请求；只有 `--yes` 才读用户 text 配置并调用，脚本不打印密钥或改个人数据库。已对公开视频执行 dry-run 和 `--mock`，后者报告明确标记 `MOCK_NOT_ACCURACY`；本轮没有执行真实调用。

使用相同的 14 张生产裁剪图，实际调用更新后的持久 Python 适配器：

| 方案                                   | 完整匹配 |             WER | 无字幕误报 | 每帧均耗时（含首次冷启动） |
| -------------------------------------- | -------: | --------------: | ---------: | -------------------------: |
| 英文窄区 EN PP-OCRv5，修复前           |     9/11 | 16/113 = 14.16% |        0/3 |                   0.266 秒 |
| 同上，收紧后的空格修复                 |     9/11 | 16/113 = 14.16% |        0/3 |       同一份真实输出后处理 |
| 完整双语区 EN PP-OCRv5 + 中文 PP-OCRv4 |     8/11 | 22/113 = 19.47% |        1/3 |                   0.511 秒 |
| 同上，收紧后的空格修复                 |     8/11 | 22/113 = 19.47% |        1/3 |       同一份真实输出后处理 |

对照上一轮英文输出加旧空格修复为 17/113=15.04%，本次为 16/113=14.16%；短词不再凭词典强拆，自动触发要求粘连 token 至少 10 字符且最佳代价领先至少 ln(8)。14 帧两种新模式均未退化；不能推广为所有英文输入绝不误拆。

英文识别器固定 EN PP-OCRv5，Det.limit_type=max 避免对狭窄区域过度上采样；英语模式保留 1280 取帧宽度。中文仅在显式 local_bilingual 时单独识别，并按重叠框移除英文模型对中文行的猜测。双语模式仍有 1 个空帧误报，英文窄区仍有两帧错误；没有宣称识别问题全部解决。

真实结果 `test-results/acceptance-20261017/local-14.json`。复现：`pnpm exec tsx scripts/audit-subtitle-ocr-local.ts SAMPLES.json OUTPUT.json`；SAMPLES 可由原 `prepare-subtitle-ocr-audit.ts` 从视频和 `scripts/fixtures/BV1ceYR65ERT-ocr.json` 生成。采样仅 14 帧、单视频，同机有其他审计任务，耗时为描述性实测；精度不是全片独立测试集。

## C：速度

最终对照固定 **同一个生产准备后视频、EN PP-OCRv5 模型、英文区域、1280 取帧宽度、默认 4 fps、精确去重逻辑**，仅切换 CPU / CUDA。指定公开视频为 **590.557 秒**（约 10 分钟，不虚报为整 600 秒），两次都处理 **2363 帧**，实际 OCR 调用 **2269 次**，相同图片复用 **94 次**。取帧调用应用真实 `videoFrameBatch`，不是采样均时外推。

| 实测阶段                                 | 修正前：英文 CPU | 修正后：英文 CUDA |
| ---------------------------------------- | ---------------: | ----------------: |
| FFmpeg 取帧                              |        55.410 秒 |         55.250 秒 |
| 本地识别（含首次初始化）                 |       522.906 秒 |        203.060 秒 |
| 合并与切句                               |         0.510 秒 |          0.429 秒 |
| 后续真实音轨 DTW 对齐                    |        11.067 秒 |         10.962 秒 |
| 取帧+识别+合并墙钟（不含另外执行的对齐） |       580.213 秒 |        260.043 秒 |

主要瓶颈是识别，单次对照识别加速 **2.58 倍**，前三阶段总墙钟加速 **2.23 倍**。对齐仍在 CPU 执行，11.067→10.962 秒不是对齐算法优化。视频准备/复制不计入取帧阶段；对齐独立运行，未将阶段之和冒充单次完整 worker 墙钟。

硬件：AMD EPYC 7663，224 逻辑 CPU；ORT CPU intra/inter 线程均 2；CUDA 使用 RTX 4090。RapidOCR 3.4.1、ONNX Runtime CPU/GPU 均 1.23.2，GPU cuDNN 9.27.0.42 / CUDA 12.9 运行库。两次为同机单次测量，机器存在其他负载，不能将倍数推广为任意客户端收益。

质量核对：逐帧比较全部 2363 帧的时间戳和文字，**0 帧不同**；14 帧人工英文参考的 CPU/CUDA 两种配置也逐条文字一致，英文 9/11、WER 14.16%、空帧误报 0/3，双语 8/11、19.47%、1/3。相同输出不代表输出正确，A/B 的质量限制继续成立。

实现：使用 ONNX Runtime 的公开 CUDAExecutionProvider、预加载与 HEURISTIC 卷积算法选项，禁用 TF32，以保留 FP32 路径；确认三个模型实际优先使用 CUDA，不静默回退冒充加速。第一次真实 GPU 测试遇到 pip cuDNN 与系统 cuDNN 子库混用的 CUDNN_STATUS_NOT_SUPPORTED_SUBLIBRARY_UNAVAILABLE，已通过 OCR 子进程启动时限定 pip NVIDIA 库搜索路径解决，没有修改系统库。CPU 环境请求 CUDA 时已实际验证返回明确安装错误。参考 [ORT 官方 CUDA 文档](https://onnxruntime.ai/docs/execution-providers/CUDA-ExecutionProvider.html)。

CUDA 为可选离线部署能力，默认仍为 API，CPU 环境不被覆盖：

```bash
LISTENING_OCR_DEVICE=cuda bash scripts/setup-subtitle-ocr.sh
# 安装到独立 ~/.cache/listening/rapidocr-cuda 后，在启动应用前设置：
LISTENING_OCR_DEVICE=cuda pnpm dev
```

自定义环境需同时设置 `LISTENING_OCR_PYTHON`。本轮实际 GPU 环境仅安装在 `/tmp/listening-acceptance-20261017/ocr-cuda`，没有给用户正在运行的服务切换设备或安装全局 CUDA。

完整性能脚本：

```bash
pnpm exec tsx scripts/benchmark-subtitle-pipeline.ts --video PREPARED_720P.mp4 --output /tmp/ocr-cpu
LISTENING_OCR_DEVICE=cuda pnpm exec tsx scripts/benchmark-subtitle-pipeline.ts --video PREPARED_720P.mp4 --output /tmp/ocr-cuda
# 对两个输出的 frames.json 分别运行 A 的音轨审计脚本，获得实际对齐耗时。
```

报告在 `test-results/acceptance-20261017/speed/`。另一条旧中文模型/OpenCV 的探索性基线被主动中止，因为它与本次生产英文 CPU/CUDA 对照的取帧链路不同；未完成结果不列入验收、不外推全片耗时。

## D：导出与翻译

使用独立临时 SQLite/媒体目录，建立 3 级目录（2 个章 / 4 个节 / 8 个 topic）和 8 个单元、16 句，单元原音频时长 3/5/7/9/4/6/8/10 秒，总计 52 秒。音频由真实 FFmpeg 生成不同频率正弦波，适用于验证切割/时长，不用于语音准确率。每句重复 2 次、速度 1.25、句后停顿 0.25 秒；每次完整导出计划总长 87.2 秒。

真实运行 28 次后台导出，解压 DOCX/ZIP 并以 FFprobe 测量训练音频：

| 验收组合                                                                                    | 次数 | 结果                            |
| ------------------------------------------------------------------------------------------- | ---: | ------------------------------- |
| 按单元，maxMinutes=null / 0.1                                                               |    2 | 通过                            |
| 按目录 1 / 2 / 3 / deepest 级，分别带/不带 maxMinutes=0.1                                   |    8 | 通过；无上限按级分别 2/4/8/8 份 |
| 按原时长 targetMinutes=0.2，跨/不跨目录                                                     |    2 | 通过                            |
| translation include=none/answers/handout × layout=interleaved/columns × missing=blank/model |   12 | 通过                            |
| 答案逐节跟随 / 独立答案文件（其余默认文末附录）                                             |    2 | 通过                            |
| 实际 PDF 导出，译文双列 / 交错，文末答案                                                    |    2 | 通过                            |

28 个组合全部通过本次检查，共 **229 个训练音轨**；plan 与 MP3 容器时长最大绝对偏差 **64 ms**（检查阈值 100 ms，含 MP3 编码帧开销，不声称逐采样点完全相等）。26 个 DOCX 导出逐份验证章节数、16 条听写题、文末答案位置或独立答案文件、原速音频时长、句音频文件存在与译文位置；独立答案模式的译文在答案文件检查。两个 PDF 用 pdf.js 实际读取生成文件：每份 16 个既有译文出现位置（讲义+答案），双列 x=303.638 pt、交错 x=56 pt，答案在音频章节之后。非视觉快照或预期值替代品。

模型翻译仅使用 mock，四个需要补全的组合各 8 次请求，共 **32 次 mock 调用**；其余 0 次。最终验证 8 条人工/字幕既有译文内容和 version=1 保持不变。没有验证真实翻译模型的语义质量。

本次矩阵没有发现产品实现失败；审计脚本早期将独立答案里的译文/表格错误地只在讲义检查，导致两次检查器失败，修正检查文件后重新完整运行。最终完整轮耗时 **181.261 秒**（不含一次性夹具创建），报告 `complete=true`，28/28，通过后保留产物供复查。未把检查器修正宣称为产品 bug 修复。

复现：`pnpm exec tsx scripts/audit-library-export.ts --output /tmp/listening-export-audit`。需要已安装 FFmpeg 依赖和 `bash scripts/setup-export-documents.sh` 的本地 PDF 工具；不需要真实 API 密钥。汇总在 `test-results/acceptance-20261017/exports/report.json`；全部 ZIP、XML、解析 PDF 文本和音频在 `/tmp/listening-acceptance-20261017/exports-accepted/`。覆盖范围为上述有限矩阵，不等同于任意书架、任意文字或真实翻译质量验收。

## 后续一次性授权验收（2026-10-17—18）

上述“不调用个人服务”描述的是此前一轮。用户随后给出一次性授权，真实视觉 API 的参考集、失败批次修复、三次未完成的全片任务、调用总数与剩余问题，统一记录在 [OCR_BV1ceYR65ERT_EVALUATION.md 的视觉 API 一节](OCR_BV1ceYR65ERT_EVALUATION.md#视觉-api2026-10-17一次性授权真实调用)。14 帧与定向回归通过并不替代全片验收；A 的人工边界真值仍缺失。此次授权不修改 AGENTS.md 的长期限制。
