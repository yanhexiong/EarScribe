# 第十轮后端验收（2026-10-19）

## 结论

**全新客户端默认得到CTC，而不是DTW。** 新建隔离缓存、下载全新CPython、执行共享环境安装，用实际 `JobRunner` / 默认适配器完成590.557秒主片的2363帧本地OCR、去重、首次模型准备和CTC，输出125句。没有PyTorch、没有复用机器已有的english-ctc环境或模型。

完整实跑还发现并修复了保存环节的旧v1判断：实际v2 CTC的15句结果被错误地按字幕漂移规则替换。失败测试复现后，用本次真实OCR检查点重放实际worker；最终125句原始时间和播放时间均与CTC适配器一致。**重放不是第二次完整冷启动**；首次完整墙钟与修复后重放分别报告。

未达到的目标：一次性量化仍约1.2GiB，没有降到800MiB；规格描述前的`a`仍未自动恢复；完整worker内存明显高于独立对齐适配器。全部列入当前未解决清单，不写成已解决。前端/UI e2e、用户配置与个人数据目录未改动，真实视觉/ASR/翻译调用 **0请求、0图片**，未发布公开资源。

## 1. 默认模型准备与内存

默认来源为Xenova固定revision `a19f851b3d42865797e410752b4c570c871e4825` 的 `onnx/model.onnx`，377887594字节，SHA256 `e46614273f03ff4b87923a965e417fa72004825522cb007c9c25633b8475490d`。配方保持QInt8、per-channel、reduce_range、仅MatMul/Gemm；成品122446098字节，SHA256 **`c9567efbe9c1b350c00a89a4cc9afa8456e83f0a632847ac176db66d8dee9a4a`**，raw输入。

既有9227成品校验通过后继续使用，不重新下载。自定义 `LISTENING_CTC_MODEL_URL` + SHA优先；HF_ENDPOINT只替换下载端点，保留revision和校验。`alignmentReview.modelSha256`与任务`alignmentModelSha256`保存完整实际SHA。共享setup现在直接包含onnx/ml_dtypes，无需额外实验安装入口。

量化逐阶段峰值（Linux EPYC 7663，单独量化进程RSS）：

| 阶段                             | 原生产流程MiB | 外部数据/原位形状回载实验MiB |
| -------------------------------- | ------------: | ---------------------------: |
| 导入依赖                         |          70.6 |                         70.7 |
| 首次加载与形状推断之后的累计峰值 |         794.0 |                        794.1 |
| 第二次形状回载之后的累计峰值     |        1196.0 |                        834.9 |
| 完成后累计峰值                   |    **1198.7** |                   **1144.4** |
| 耗时秒                           |         9.152 |                        8.592 |

ORT1.31的`ONNXQuantizer`在动态Gemm改写后再次调用`save_and_reload_model_with_shape_infer`；该函数深拷贝ModelProto、写外部权重、重新加载。除原始权重外，protobuf及量化构图也保留内存，所以实验去掉这次深拷贝仍在最终构图升到1144MiB。两种输出均为同一c956 SHA。**未采用替换第三方内部函数的实验补丁**，收益约54MiB且仍不达800；诊断代码只在`scripts/audit-ctc-quantization-memory.py`。

生产改为下载前、量化前检查Node24的`availableMemory()`（含cgroup约束），至少1400MiB可用才执行；不足时具体warning+DTW。此检查不预留内存，不能保证别的进程随后抢占内存时仍安全。旧成品缓存和自定义int8不需要量化。取消不启动回退工作；源SHA/成品SHA/下载中断/量化失败/依赖缺失均有测试。

### 新成品试听阈值

按第八轮已有阈值网格，仅在BV1M5miBiEQd的冻结241句集合选点，再验证主片126句；没有按主片调阈值。误标只统计已验证且无>300ms错误的句子，未验证标记不冒充误标。

| 集合 / 阈值       | 标记数 / 比例     | 大误差端点召回 | 已验证误标句 |
| ----------------- | ----------------- | -------------- | -----------: |
| 调参 / 0.0001     | 31/241，12.9%     | 2/3            |            3 |
| 调参 / 原0.00032  | 39/241，16.2%     | 2/3            |            3 |
| 调参 / **0.0005** | **43/241，17.8%** | **3/3**        |            4 |
| 调参 / 0.001      | 46/241，19.1%     | 3/3            |            7 |
| 主片 / 原0.00032  | 19/126，15.1%     | 2/2            |            4 |
| 主片 / **0.0005** | **19/126，15.1%** | **2/2**        |            4 |

选择0.0005：恢复调参集全部已知大误差召回，避免0.001的额外误标。旧9227成品仍为0.00032。以第九轮清洗后的125/239句生产文稿重跑，新阈值标记16/125（12.8%）与40/239（16.7%），对应冻结参考的大误差召回均2/2；这与上表不是同一文稿集合，不能直接解读为阈值优化收益。

## 2. 全新客户端实际worker

隔离目录 `/tmp/listening-round10-fresh-Khm2jewP`；独立XDG_CACHE_HOME、UV_CACHE_DIR、UV_PYTHON_INSTALL_DIR，`UV_PYTHON_PREFERENCE=only-managed`。启动前清除LISTENING/HF覆盖环境变量，未读用户API配置。CPython3.11.16解释器实际位于该目录，`torchInstalled=false`。ORT1.31.0、onnx1.17.0、NumPy2.4.6、ml_dtypes0.5.3、RapidOCR3.4.1；运行CPU OCR和4线程CTC。

安装 `bash scripts/setup-local-inference.sh` 耗时12.205秒。审计脚本使用真实运行时、SQLite任务队列和默认JobRunner，不注入OCR或声学mock。英语裁切区域left/right=.04/.96、top/bottom=.9375/1，4fps。媒体准备使用同一公开视频与PCM16音轨；材料和任务仅写临时数据目录。

| 完整冷运行步骤                |          秒 |
| ----------------------------- | ----------: |
| 保存媒体、准备视频            |      34.741 |
| 取帧+英文OCR+检查点           |     624.377 |
| 清洗、去重、词投票、分句      |       0.569 |
| 拼写检查                      |       0.711 |
| 声学准备总计（含下列子步骤）  |      85.022 |
| ↳ 下载fp32+源校验             |    约19.980 |
| ↳ 量化+成品校验/发布          |    约10.204 |
| ↳ CTC加载、推理与回溯         |    约54.522 |
| 保存                          |       0.092 |
| **完整任务墙钟（不含setup）** | **745.512** |
| **包含setup**                 | **757.718** |

子步骤通过200ms任务事件采样计算，为近似值；不将它们加到已经包含子步骤的声学总计。取帧、识别与缓存交错执行，624.377秒是合并阶段墙钟，不伪造精确的独立OCR/取帧耗时。

下载资产payload合计 **582612166字节（582.612MB / 555.622MiB）**：解释器与依赖196852221字节（包括docopt构建用setuptools）、单独英文识别器7872351字节、fp32 377887594字节。RapidOCR包自带的检测/方向/中文模型已计入wheel，不重复加。根据实际安装的缓存来源清单、资产Content-Length及模型文件核对；不含包索引元数据、HTTP/TLS开销和验收HEAD请求流量，不是抓包所得线上总字节数。最终CTC目录只有122446098字节的int8，没有fp32、`.pth`或临时下载目录。

输出：`alignmentEngine=wav2vec2-base-960h-onnx-int8-v2-c9567efbe9c1`，完整SHA如上；2363帧、197字幕条、125句、16句重点试听，125句仍要求人工确认。英语单语任务译文0句是输入选择，不是中文提取失败。自动拼写检查仍报告50处候选；不将待校对文稿声称为正确原文。

### 完整任务暴露的保存错误及修复

初次cold输出的实际引擎为CTC，**引擎回退DTW为0**，但保存判断只识别精确旧字符串`…-v1`；`…-v2-<SHA>`误走字幕±1.5秒门限，15句保存值偏离实际CTC。先写回归：字幕0–3000ms、CTC1900–4000ms，原实现错误存0–3000；修复后正确保留CTC并生成1820–4120ms播放范围。

随后复用该cold任务保存的2363个真实帧检查点、同一模型，重跑合并→CTC→保存：**64.767秒，125句原始/播放边界与独立生产CTC逐项相同，保存差异15→0**。不再出现“偏离字幕1.5秒”或声学交叠warning。此处没有重新OCR、没有重新下载，也没有把重放写成第二次完整冷运行；旧修订不静默覆盖。首次审计还有一次错误engine枚举的脚本输入失败，发生在OCR前，已修为`local_english`；不算产品OCR失败。

下载与推理进度单位另修为字节/秒，量化期间清除上一阶段计数，避免旧“帧”单位或下载百分比留在量化详情。该改动有测试；回放运行使用修复后的生产代码。

### 峰值口径

| 测量对象                          |       峰值MiB |
| --------------------------------- | ------------: |
| 完整cold worker进程树，含首次量化 |    **1671.3** |
| cold期间OCR阶段（200ms子采样）    |        1025.4 |
| cold期间CTC阶段（200ms子采样）    |         938.0 |
| 修复后检查点重放worker进程树      |     **900.2** |
| 独立生产CTC适配器：主片 / 调参片  | 589.9 / 599.1 |

完整峰值以20ms采样计算，阶段子采样约200ms；不含测量器和浏览器。单独适配器≤600MiB**不代表**实际worker≤600MiB，后者还有OCR/任务检查点/Node进程开销，列为后续优化。量化800MiB目标没有通过。

### 保存端点抽查

下列为修复后实际worker保存值，序号从1开始，覆盖开头、中段、结尾及两条低置信度句。与CTC适配器逐项核对一致；不是人工试听≤50ms真值。完整文字、置信度与两次输出存入fixture。

| 句  | 文字摘要                                                           | 编辑/词核心ms | 播放ms        | 重点试听 |
| --- | ------------------------------------------------------------------ | ------------- | ------------- | -------- |
| 1   | Okay, picture this: It's 2021.                                     | 160–2660      | 80–2780       | 否       |
| 2   | It's the height of the pandemic crypto boom.                       | 3140–5480     | 3060–5600     | 否       |
| 11  | 16 gigs of GDDR6 memory.                                           | 57740–60280   | 57660–60400   | 否       |
| 21  | from 36 compute units in the PS5 to just 24 in the BC-250.         | 107240–112140 | 107160–112260 | 否       |
| 41  | First up is the hackery to first boot your BC-250 that is, in my … | 200480–205680 | 200400–205800 | 否       |
| 61  | Man, with the unlocks, this thing is, flies.                       | 298180–301620 | 298100–301740 | 否       |
| 81  | But there are some issues, and I'm gonna start with the smaller o… | 396140–399340 | 396060–399460 | 否       |
| 101 | but there's only-so many ports on-this thing and I don't recommen… | 486160–490640 | 486080–490760 | 是       |
| 111 | But with that said, the community hasn't fully given up on those.  | 534180–536160 | 534100–536280 | 是       |
| 125 | That was pretty cool.                                              | 589500–590120 | 589420–590240 | 否       |

临时客户端目录（新解释器、安装包缓存、模型、SQLite和媒体副本）**已删除并检查不存在**。保留的是目录外的无密钥审计记录和随仓数值fixture；未将媒体或模型提交。

## 3. 同字幕跨帧词投票

在已合并字幕内部建立词级编辑对齐/混淆槽，按出现次数、置信度选择观察值；只接纳同时间区间的近完整英文行。数字/否定词变化、两个都合理的词、滚动残留/背景内容词插入均不静默采用；不允许多数空槽删掉实际词。至少三帧参与，胜出词至少两次且过半；只有词级证据足够时改变代表文本。

实际看图核对全部最终变化：

| 视频 / 时间           | 之前                                                     | 之后                                               | 改变词 / 看图正确 / 看图错误 |
| --------------------- | -------------------------------------------------------- | -------------------------------------------------- | ---------------------------- |
| 主片405.000–407.250秒 | `but itbut'some folks just mount them in computer cases` | `but some folks just mount them in computer cases` | **1 / 1 / 0**                |
| 调参片全片            | 无最终变化                                               | 无最终变化                                         | **0 / 0 / 0**                |

开发中还发现两条危险候选：`kind'of'usable`被简单槽对齐缩成`usable`、`combat'game`缩成`game`。增加已知词片段保护和失败测试后，两条均不改变，不将过滤后的0误改隐藏成从未出现过错误候选。

规格描述前`a`在51.750秒原画面可见，但稳定EN识别观察都是`decent…`。早期损坏背景串中的单个`a`不构成可靠多数；**投票未恢复该冠词**。必须改善图像识别/遮挡处理或人工校对，不能靠语言猜词补齐后声称OCR投票成功。

### 两视频冻结配对重测

先固定同一c956模型/raw输入，再比较投票前后，避免把模型变化当成文稿改善。主片125句仅第84句文字改变，124句进入冻结配对；所有VAD已验证端点仍在该集合（51首/9尾）。调参片239句输入逐项相同（53首/8尾），因此同一实跑对应前后输入，不虚称做了两次不同推理。MMS是相关模型辅助参考，不是独立人工真值。

| 视频 / 参考      | 配对句数 | 首/尾截断 前→后 | 合并绝对误差中位/P95 ms 前→后 | 回退 前→后 |
| ---------------- | -------: | --------------- | ----------------------------- | ---------- |
| 主片 / VAD验证   |      124 | 2/0 → 2/0       | 72/120 → 72/120               | 0→0        |
| 主片 / MMS辅助   |      124 | 10/5 → 10/5     | 80/920 → 80/920               | 0→0        |
| 调参片 / VAD验证 |      239 | 4/0 → 4/0       | 64/132 → 64/132               | 0→0        |
| 调参片 / MMS辅助 |      239 | 15/15 → 15/15   | 80/600 → 80/600               | 0→0        |

主片单独首端点P95为120ms，尾端点P95为832ms（只有9个已验证尾端点）；合并P95为120ms不表示尾部没有长尾。修改句第84句核心404920–410780ms、播放404840–410900ms前后相同，没有给它伪造新人工参考。

| 独立生产适配器实跑     |     秒 | 进程树峰值MiB |
| ---------------------- | -----: | ------------: |
| 主片投票前             | 58.347 |         589.5 |
| 主片投票后             | 59.534 |         589.9 |
| 调参片（前后文稿相同） | 98.951 |         599.1 |

同机有cold OCR活动，耗时不是独占机器基准；内存分别按各进程树记录，不混加。调参片约15.36分钟，不能拿98.951秒直接当10分钟耗时。与第九轮相比的轻微墙钟变化不声称算法变慢/加速。

## 4. 验证、复现与剩余工作

- 全仓Vitest：**69文件，551通过，2跳过**；`pnpm check`、领域边界检查、**13项Python CTC回归**、后端tsup构建通过。
- 覆盖默认/旧缓存/显式覆盖、校验、下载中断、取消、量化失败、两次内存检查、实际SHA写入、单位进度、词投票与版本化CTC保存。旧v1限定回归已保存失败输出并转绿。
- 本轮不运行UI e2e、不修改UI；上轮两项过时规格按用户指示交前端处理。
- 第1–10轮当前未解决清单集中在[IMPLEMENTATION_STATUS](IMPLEMENTATION_STATUS.md)：云API全片/留出/并发、剩余对齐错误、量化和完整worker内存、漏词和中文混合背景、保护范围覆盖及跨平台冷启动。前端只列FE编号。已接受的旧MMS参考退化、关键帧减量和17%标记比例不再列为待修复。
- FE-30：默认准备、SHA和保存修复；FE-31：词投票证据。没有改前端布局或API配置。

随仓证据：`scripts/fixtures/round10-acceptance.json`，包含冻结参考、前后文字、逐句范围与置信度、阈值网格、量化剖析、cold/replay结果、10句抽查、下载清单及删除确认。原始全量帧/任务/事件/测量日志留在 `/tmp/listening-acceptance-round10/`，不提交媒体。

复现入口：

```bash
# 新客户端：独立临时目录，不指向个人数据。
ROUND10_ROOT="$(mktemp -d /tmp/listening-client-audit-XXXXXXXX)"
XDG_CACHE_HOME="$ROUND10_ROOT/cache" UV_CACHE_DIR="$ROUND10_ROOT/uv" \
  UV_PYTHON_INSTALL_DIR="$ROUND10_ROOT/python" UV_PYTHON_PREFERENCE=only-managed \
  bash scripts/setup-local-inference.sh
# --entry使用打包后的审计入口，避免tsx计入进程峰值。
pnpm exec esbuild scripts/audit-fresh-local-worker.ts --bundle --platform=node --format=esm --packages=external \
  --alias:@listening/runtime=./packages/runtime/src/index.ts \
  --alias:@listening/materials=./packages/materials/src/index.ts \
  --alias:@listening/contracts=./packages/contracts/src/index.ts \
  --alias:@listening/domain=./packages/domain/src/index.ts \
  --alias:@listening/storage=./packages/storage/src/index.ts \
  --alias:@listening/providers=./packages/providers/src/index.ts \
  --alias:@listening/sources=./packages/sources/src/index.ts \
  --outfile=test-results/fresh-worker.mjs
python3 scripts/measure-local-worker.py --root "$ROUND10_ROOT" --output /tmp/audit-output \
  --entry test-results/fresh-worker.mjs --video PUBLIC.mp4 --audio PUBLIC.wav
# 仅重放已有真实OCR检查点时额外传 --resume-task /tmp/audit-output/task.json；报告明确标记replay。
# 模型内存诊断：两个模式只用于scripts，不修改生产ORT。
"$ROUND10_ROOT/cache/listening/local-inference/bin/python" scripts/audit-ctc-quantization-memory.py --source model.onnx --output diagnostic.int8.onnx
"$ROUND10_ROOT/cache/listening/local-inference/bin/python" scripts/audit-ctc-quantization-memory.py --source model.onnx --output experimental.int8.onnx --external-shapes
# 配对评分可省略--new-reference，只评分冻结的未变集合；不拿旧参考假扮变化句新真值。
# 检查并保留目录外的审计报告后，删除本次新建的临时客户端目录。
rm -rf -- "$ROUND10_ROOT"
```

新客户端的默认CTC部署缺口已经关闭；量化内存、worker整体开销和缺少可靠帧支持的漏词仍开放。
