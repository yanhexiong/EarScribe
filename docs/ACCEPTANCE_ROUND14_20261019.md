# 第十四轮后端验收（2026-10-19）

执行：Claude 直接修改后端，Sonnet 子代理负责量化内存实验和端到端复跑。范围仅后端、脚本、后端测试与文档；未改前端或 UI e2e，未读写用户 API 配置，未写个人数据目录。真实视觉/ASR/翻译 API 请求 **0**。

提交：`9763137`（补完第十三轮报告）、`d9f8d92`（居中字幕背景裁剪）、`2f4ab03`（量化内存）、`227b21a`（选区边缘保护）、`7e29008`（OCR 可视化延迟加载）。

## 1. 背景文字混入字幕（第十三轮遗留：第 53 句）

第十三轮冷任务第 53 句为 `managed to … two gigahertz NUKEM TACM to return to thebut we also managed …`，边界置信度 0.963 且未标记试听。逐帧核对（主片 BV1ceYR65ERT）：

- 273.25 / 273.5 秒无字幕，`NUKEM`、`TACM` 来自主持人 T 恤印字（单帧、非词典词）。
- 274.5–275.5 秒，终端画面 `Press Enter to return to the …` 与字幕同一行，检测器把两者合成一个框，识别为 `to return to thebut we also …`；275.75 秒一帧把背景拆成高度只有一半的独立框。

### 做法

1. `scripts/subtitle-ocr.py` 对英文行同时返回每个词的横向范围（`return_word_box`，60 帧实测额外耗时约 1%）；仅在词序与行文本一致时附带，经 `classifyOcrLines` 存为 `SubtitleOcrPreviewLine.wordSpans`。
2. `packages/materials/src/subtitle-caption-axis.ts`：
   - 从高置信度长行学习字幕中心；中心离散度（中位绝对偏差）超过半个字高时整套规则关闭（左对齐或移动字幕）。两部测试视频均为中心 589、偏差 1 px。
   - 同一行（合并检测拆开的左右半框）内，寻找关于中心对称（容差 0.75 字高）的最宽连续词串；边界上的非词典粘连词只在内部切出已知词时切开（`thebut` → `but`）。
   - 只有被裁掉的一侧有背景证据才执行：边界是粘连词、被裁词过半为非词典词，或与字幕有可见间隙；保留串须占整行宽度 ≥60%。没有证据时（例如检测器漏掉了字幕另一端的词）不动。
   - 行触及选区左右边缘（字幕本身比选区宽）时不裁。
   - 完全位于中心一侧且 ≤3 个词的行视为页面/台标文字（`LT`、`HD`、`Windows Update`）；更长的偏移字幕（姓名条旁右移的 `So our new writer wired it all up for him`）保留。
   - 单帧、1–2 个 ≥3 字母的非词典词、置信度 <0.95、前后 500 ms 内无重复的行视为一次性背景（`NUKEM`、`TACM`）；含连字符的复合词按部件判断（`special-interests` 保留）。
3. 原文保存在 `rawText`，每处删改记录在 `ocrCleanup.removed`（新原因 `off_centre_affix`、`off_centre_background`、`isolated_unknown_fragment`）。

### 保存帧对照（同一输入，旧/新清洗代码）

`scripts/audit-caption-axis-words.py` 对行不对称的帧重新本地识别并附上词范围（主片 62 行、调参片 201 行），再用 `scripts/audit-subtitle-round12.ts` 生成最终句子比较：

| 视频   | 句数 旧→新 | 变化句组 | 逐图结论                                                                                    |
| ------ | ---------: | -------: | ------------------------------------------------------------------------------------------- |
| 主片   |  124 → 124 |        3 | 全部为删除背景：`TKEM`、第 53 句、重复残片 `but there's onl`                                |
| 调参片 |  239 → 239 |       11 | 全部为删除背景：`Windows Update`、`LT`/`HT`/`L`、`links Finally,`、`AHBLOC`、乱码网址片段等 |

开发过程中被逐图发现并修正的误删：右移字幕 `So our new writer…`（姓名条）、`special interests`（连字符复合词）、`tracing,`（检测漏掉另一端 `a decent` 导致不对称）、`goes`/`consumption.` 被切成词典碎片、选区边缘的宽字幕（273.0 / 206.25 秒）。均已加回归测试。保守取舍：`caveats`（大号字体叠在字幕左侧）、`Magnetic Cable Management`、`NetZero and DSL Extreme.` 一行因缺少背景证据或触及边缘，维持原样。

### 端到端复跑

Sonnet 用第十三轮同一视频与音频、`scripts/audit-fresh-local-worker.ts` + `scripts/measure-local-worker.py`，在全新隔离数据目录做完整导入、本地 OCR、清洗、CTC 对齐和保存（复用已缓存的 int8 模型，未重测首次量化）。客户端副本已删除，输出在远端 `/tmp/listening-acceptance-round14{,b}/`。

| 指标                    |            第十三轮冷任务 | 第十四轮（d9f8d92） | 第十四轮 b（7e29008） |
| ----------------------- | ------------------------: | ------------------: | --------------------: |
| 状态 / 引擎             | needs_review / CTC c9567e |   同左，无 DTW 回退 |     同左，无 DTW 回退 |
| 句数                    |                       121 |                 121 |                   121 |
| 英文行带 wordSpans      |                         — |         2308 / 2400 |                     — |
| 进程树墙钟              |                   620.5 s |             461.5 s |           **366.7 s** |
| frames 阶段             |                   341.7 s |             255.6 s |           **170.5 s** |
| OCR 原生总计（1264 张） |        353.6 s（1274 张） |             247.8 s |           **162.5 s** |
| 进程树峰值              |  1503.4 MiB（含首次量化） |           987.5 MiB |             984.4 MiB |

第十三轮与第十四轮差异恰为两句：第 16 句去掉开头 `TKEM`；第 53 句变为 `… to two gigahertz but we also managed to get the full 40 CUs of our GPU working.`。第十四轮 b 与第十四轮 121 句完全相同。

第十四轮复跑的删除清单里，`nanaged`、`two gigahert`（273.0 秒）和 `wh`（206.25–209.75 秒）是比选区更宽的真实字幕被误裁的词（最终句子靠跨帧投票恢复，未受影响）。`227b21a` 增加选区边缘保护后，第十四轮 b 中这些条目消失，`off_centre_affix` 42 → 22；其余新原因删除为 `x`/`x A`、`11. Ins`、`to return to the`、`caveats`、`TKEM`、`but there's onl`、`NUKEM`、`TACM`。

第十四轮相对第十三轮的提速部分来自本次未重新量化、并行负载不同，不能全部归因于代码；第十四轮 b 相对第十四轮为同一环境的对照：OCR 原生总计 −34%（检测不变，节省来自可视化延迟加载），整次任务 −21%。

## 2. 首次量化内存（B-05）

Sonnet 剖析：ORT `ONNXQuantizer.__init__` 在 `replace_gemm_with_matmul` 后调用 `save_and_reload_model_with_shape_infer`，对 378 MB 模型深拷贝、保存、再加载，是第三份整模型副本。本模型无 Gemm、无子图，这次重载是恒等操作。

`scripts/quantize-english-ctc.py` 在固定版本（onnxruntime 1.31.0、onnx 1.17.0，与 requirements 一致）下跳过该重载，并补上 ORT 外部数据往返留下的 `data_location=DEFAULT` 标记，使成品逐字节一致；其他版本走 ORT 原路径。

| 方案                                  |      峰值 RSS |  秒 | 成品 SHA                        |
| ------------------------------------- | ------------: | --: | ------------------------------- |
| ORT 原路径                            |    1199.7 MiB | 9.5 | c9567e…9a4a                     |
| 只去掉深拷贝                          |    1146.0 MiB | 9.2 | 一致                            |
| 跳过重载、补标记（采用，Claude 复测） | **796.8 MiB** | 7.6 | **c9567e…9a4a，122446098 字节** |

下载/量化前可用内存门槛由 1400 MiB 下调为 **1000 MiB**。剩余峰值来自首次 `onnx.load`（文件字节与解析后的 protobuf 同时存在）。

## 3. OCR 速度（B-10）

cProfile 显示 rapidocr 3.4.1 每次调用都新建结果可视化对象 `VisRes`，并经 OmegaConf 重新解析字体 YAML（每张字幕裁图约 90 ms，约占 OCR 总时间三分之一）。适配器从不绘图，现于固定版本上把字体配置、字体路径和图片加载器改为用到时才加载。同 60 张裁图：识别行、框、分数完全一致，引擎耗时 11.89 → 8.78 秒。

## 4. 验证

- 全仓 Vitest：75 文件，596 通过、2 跳过；`pnpm check`（含领域边界）通过。
- Python：OCR 适配器 3 项通过（新增词范围测试）；CTC 回归 16 项中 15 通过，1 项为实验性 star/skip 路径，需要运行环境未安装的 numba（与本轮改动无关）。
- 新增 `subtitle-caption-axis.test.ts` 6 项，均使用真实帧的词坐标。
