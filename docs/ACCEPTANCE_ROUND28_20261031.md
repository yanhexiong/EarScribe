# 第28轮验收：译文结构编辑、无损导入、局部CTC缓存与领域/页面拆分

执行日期：2026-10-31。基线 `b648376`；交付提交以外置 `~/claude-scratch/round28/final-validation.json` 的 `commit` 为准。本轮主管负责设计、整合、逐项diff审查和最终验证，三个 `luna_worker` 分别负责 Web 交互、视频导入、CTC 实现/实测；领域和材料页面拆分由主管完成。各代理文件所有权互斥。

## A. 校对交互

- 合并先把已有译文物化到编辑草稿，再按顺序直接拼接；中文之间不加空格，不修剪用户原来的空白。拆分按英文切点比例寻找邻近中文标点，**只提出建议**，用户可以修改前后译文并明确确认。未确认建议时，保存仍保留完整译文到前半句，后半句持久化为“译文待补”。没有合适标点时同样保留第一半并标记第二半。
- 新增可选 `translationNeedsReview` 契约字段，原文/译文/待补状态在同一修订事务保存，无数据库版本升级。显式/继承的非空译文，以及直接保存单句译文都会清除标记。“有问题”筛选能找到待补句，不把普通纯英文材料所有缺译文的句子一律列为错误。
- “翻译这句”先保存结构草稿，再以返回的新修订、新句ID提交任务；不对临时ID调用接口。没有文字模型时显示手动填写提示。本轮没有调用真实云端服务。
- 拆分/合并/撤销/重做的历史包含英文、中文草稿、待补标记和起止时间。自动译文尚未加载时不允许结构修改，避免用空数组覆盖旧译文。候选建议本身不属于已应用编辑。任务ID变化不再触发译文hook的修订重置；延迟生成请求期间新输入的别句译文不会被任务返回清空，新增单元回归。
- 左栏和句表之间、视频和当前编辑区之间新增可拖动/键盘调整的分隔条；浏览器记住尺寸，localStorage 读写均 try/catch。1440×900 默认视频至少320px，三个主按钮和文本/时间字段不需内部滚动即可使用；主动展开参考图/特殊编辑提议时允许内部滚动。小于1100px仍上下排列，低高度恢复文档流。
- 双击视频或点击预览按钮打开可拖动、非模态的原生 `<dialog>`；静音画面共用原时间轴时钟，不创建第二音频播放器；关闭/Escape 返回焦点。长快捷键提示收为当前句标题中的“快捷键 ?”，复用原帮助。
- 实测顺手修复：任务横幅在全宽 portal 中，旧上传测试不应在视频设置面板内部找；更多操作弹层不能被紧凑编辑器裁掉；拆分提议展开时允许编辑区内部滚动，保证拖动后仍能确认；浮窗拖动手势用Element判断按钮祖先，避免点X的SVG被误判成拖动而吞掉关闭；句表包含元数据/排除行时，页脚总数按实际列表计算，不再出现“显示113 /105句”。筛选徽章仍按有效学习句统计。

## B. 本地导入：profile与处理策略

根因有两处：画面处理总是 libx264 重编码；音轨导入又把已经可播放的 MP3 重新编码。只修画面后完整导入仍约31.5秒，其中音频编码31.076秒，所以一并去掉了无收益音频编码。

- ffprobe 决定视频路径：H.264 420→faststart MP4 stream-copy，VP9/AV1 支持的420格式→WebM；不兼容编码才重新编码。MP3/AAC/Opus分别直接封装为MP3/M4A/Ogg；其他音频保留既有转换。
- 本地导入原本就是 `local_import` 任务，现在回报封装/转码阶段与时间进度。材料页上传视频也先保存导入资产，然后返回 `video_fetch` 任务；HTTP不等待转码。内部checkpoint只存资产ID，通过既有资产校验读取，不把本地路径放进公开input。
- 选择“准备结束后才能OCR”：尚未就绪的源文件不作为页面预览/OCR输入，避免两条解码路径和错误的画面就绪状态。排队/进度/取消和返回页面后的恢复沿用统一任务层。取消停止子进程；失败保留已有可用画面，资产保留供重试，删除任务时释放。

同一台机器，墙钟毫秒；每项为实测一次，不把不同运行的分阶段值拼成总计：

| 样本                                                | 旧画面准备 |        新画面准备 |      旧完整导入 | 新完整导入（上传+worker） |
| --------------------------------------------------- | ---------: | ----------------: | --------------: | ------------------------: |
| 视频A：545.011s，1280×720，H.264 High/yuv420p + MP3 |     35,505 |       168（copy） |   R27留存71,451 |        **812**（173+639） |
| 45.012s生成样本：MPEG-4 Part 2 + MP3                |      3,457 | 3,058（仍需编码） | 本轮中间版5,574 |     **3,065**（65+3,000） |

独立阶段profile：A音频probe27ms、copy101ms、媒体probe/hash/保存36ms、画面remux171ms、建材料8ms；343ms只代表这组阶段探针，任务总639ms另有IO/进度/调度。样本生成/模型不计入导入时间。

Chromium153通过实际HTTP流播放和seek：A到271s、MPEG-4转码结果到20s、AAC/M4A与Opus/Ogg到2s后继续播放，四条Range请求均206且Content-Range正确，无pageerror。不是只以ffprobe能解码代替浏览器验证。证据：`round28/b-import/measurements.json`、`b-import/compatible-audio/browser-playback-check.json`。测量服务4406已关闭。

## C. 整轨特征复用于单句

审查发现上一轮整轨推理本来已经从sample0开始，窗口固定320,000 samples（20s）、1s上下文、20ms输出步长，因此无需改变模型/窗口网格。此次让局部请求显式携带整轨音频与绝对范围，按floor(start/20ms)、ceil(end/20ms)切片，再把DP结果映射回绝对时间；不再对裁剪音频重新推理。

- OCR/英文ASR全轨任务准备阶段保存规范16kHz单声道PCM；后续单句直接复用，避免命中emissions后仍重新解码整轨。缓存按media内容SHA和owner索引；PCM与emissions共用原512MiB LRU和材料删除清理，超大PCM使用临时文件并在finally删除。没有第二套缓存管理器。
- 单句使用前后各200ms上下文；非CTC适配器保持旧局部裁剪行为。冷缺失时生成整轨缓存，然后同样走切片DP，取消仍传播。
- Python依赖/模型验证按aligner实例缓存成功结果，失败可重试；CTC与VAD共用一个Python调用，VAD逻辑原样提取。VAD坏数据只加中文warning，保留有效CTC结果。没有新增Python依赖。
- **旧缓存没有变更网格和内容**，schema/version1可继续复用；没有为了切片而无谓失效旧NPZ。新PCM只是辅助缓存，删除后可重建。

视频A实测（使用正式VAD，不关闭校验凑时间）：

| 场景                                          |                                      墙钟 | 说明                                                                               |
| --------------------------------------------- | ----------------------------------------: | ---------------------------------------------------------------------------------- |
| 正常暖缓存，109次逐句对齐                     | 中位**862ms** / P90 **903ms** / 最大987ms | 包含worker helper、局部ffmpeg、校验、Python DP+VAD；不含任务队列/持久化/浏览器轮询 |
| 同一测量运行时预热                            |                                   1,383ms | runtime预热；不宣称每次都≤1秒                                                      |
| 整轨WAV已就绪、无emissions的冷请求            |                              **45,923ms** | 建整轨特征；下一句876.9ms                                                          |
| 从未手工种PCM的真实全轨准备→完整对齐→首个单句 |  准备115.77s；全轨6.666s；首句**884.5ms** | 准备以1个CTC线程跑，另有新JIT目录首笔4.860s；只发生一次整轨解码，单句只裁局部      |
| 复用整轨特征重放ASR全文                       |                                    6.730s | 1,728词、109句，所有文本/起止时间与R27一致                                         |
| 复用整轨特征重放OCR全文                       |                                    7.436s | 1,763词、108句，所有文本/起止时间与R27一致                                         |

单句对照整轨共218个句首/句尾：偏差中位0ms、P90 20ms、最大200ms。全轨逐词/逐句零变化；OCR WER 5.3216%、CER 15.4466%，ASR WER4.6784%不变。中文CER仍含继承的既有译文；参考边界来自已有全轨对齐，**不是独立人工声学真值**。本轮没有重新跑整段OCR/Whisper识别器，也没有重新测R27“单句独立推理”的旧耗时，不虚构前后倍数。

原始证据：`ctc-profile/ctc-range-profile-200ms.json`、`ctc-cold-vad/ctc-range-profile-200ms.json`、`ctc-profile/ctc-fulltrack-replay.json`、`ctc-profile/ctc-ocr-fulltrack-replay.json`、`ctc-preparation-flow/report.json`和`first-partial-after-full-alignment.json`（均在round28目录）。冷请求45.9s使用已准备好的整轨WAV；该JSON未固化线程预算，基准未显式覆盖时按代码默认推算为总预算8、窗口worker1/intra8。115.8s从源媒体开始，显式cpuThreads=1/windowWorkers=1给OCR留预算。两者工作范围、线程和预热不同，不能直接当作优化前后。

## D. 按职责拆分

| 原文件                               | 基线行数 | 最终行数 | 拆出的职责                                                                                    |
| ------------------------------------ | -------: | -------: | --------------------------------------------------------------------------------------------- |
| `apps/web/src/pages/materials.tsx`   |     3480 | **1148** | 材料列表、总览/练习选择、草稿保留、修订保存、处理操作/设置、挖空编辑/预览、阶段流转、方案生成 |
| `packages/domain/src/application.ts` |     2399 | **1113** | scoped上下文、材料/修订写入、发布校验纯函数、挖空编制、复习调度/作答                          |
| `apps/worker/src/runner.ts`          |     1309 |     1292 | 抽出任务声学对齐适配器                                                                        |

每次只移一个职责；无转发桶文件，无回到application/materials页面的循环依赖。域层75个原函数、Web43个具名函数/handler逐一AST对照，4个JSX子树及材料主页面内联对照通过；拆分提交未改既有测试断言。只删除抽出后失去消费者的imports，没有顺带重写算法。新增非测试模块≤600行，由最终源码检查记录各文件行数。

证据：`domain-extraction-equivalence.json`、`web-extraction-equivalence.json`、`web-jsx-extraction-equivalence.json`及scratch/scripts的对照脚本。

## 验证、截图和环境

- 中间只执行相关测试和定向浏览器；最终提交根目录执行 `pnpm -s check`、`pnpm -s test`、Python unittest discover；隔离 `round28/final-mirror` 执行 `pnpm build && pnpm exec playwright test`，retries=0。准确退出码、测试数、耗时、日志尾部以 `round28/delivery-checks.json` 和 **`round28/final-validation.json`** 为机器记录，只有所有exitCode为0且commit等于交付HEAD才交付。
- `final-source-and-dist-verification.json`逐文件SHA256确认镜像与根源码一致，根目录dist/和apps/web/dist的SHA256及mtime与开始时一致。未在根目录构建。
- 数据使用ltt-test只读DatabaseSync + VACUUM INTO并复制media/documents到round28/data，没有复制或读取secrets；浏览器4405仅对该副本操作，测试结束关闭。4402及其部署worktree完全未动，不做prune。真实用户目录未写入，云API调用0。
- 真实浏览器截图在 `~/claude-scratch/round28/shots/`：`workspace-default-1440x900.png`、`workspace-resized-1440x900.png`、`video-floating-1440x900.png`、`translation-split-proposal-1440x900.png`、`translation-split-confirm-visible-1440x900.png`、`translation-pending-1440x900.png`、`workspace-1024.png`、`workspace-390.png`。默认截图为视口截图，非整页；指标和撤销/刷新实测在 `browser-acceptance.json`。

### 过程纠正

- 8074748首次完整Playwright：140通过/2失败，8.4分钟，retries=0，证据保留round28/first-full。一项是新引入的合并待补误标：普通纯英文、两句均无译文时不应凭空标记“译文待补”，修为只继承显式待补标记，新增空草稿/来源标记回归。另一项是旧测试用End假定文稿只有一条视觉行；紧凑双栏允许换行后，End停在视觉行尾，不能代表全文末尾。合并误标由85f74f8修复；该历史用例改用Control+End定位全文末尾，保留原先全部文本、时间及原生/工作区撤销断言。在新最终提交重跑全部，不以定向重跑代替全量。

- 首次最终候选6408bd3的完整Vitest：160文件通过/1文件失败，999通过/1失败/2跳过。唯一失败是旧本地导入集成测试把AAC强制转MP3作为断言；产品正确保留AAC。回归改为要求audio/mp4、.m4a以及输入/导入结果的AAC包SHA256逐字节相同，原有任务/时长断言保留。首次日志保存round28/first-checks；修复后重新进行最终完整验证。

- `7068d83`暂存时发生共享index竞态，混入另一代理已经准备好的4个Web生成提取路径；主管逐项审查其差异，行为未改，后续改为所有代理不stage、主管唯一stage。该笔没有达到“只一个职责”的理想粒度，不改写历史隐瞒。
- `0abec8b`提交消息把该笔Python emissions测试数写成7，实际独立源码快照执行4项；后续`a733e36`消息已更正。相关Python完整集另在最终交付执行。
- 定向浏览器最初因旧2轨CSS覆盖、任务portal选择器、弹层裁剪和旧测试数据不含译文而失败；逐一修正后重跑。未开启重试掩盖失败。Python定向命令曾因模块路径写错而导入失败，改正确PYTHONPATH/真实测试文件后通过。

## 下一轮与部署

本轮不处理云ASR、OCR模型和存储冷路径。后续候选：独立人工声学边界参照、首次Python/JIT启动成本；不承诺所有冷请求≤1秒。页面和领域的大文件拆分已达本轮上限要求。

部署：使用最终验证JSON对应提交更新独立部署worktree，在该worktree构建后重启server+worker；不在运行中的旧dist上覆盖构建。没有SQLite schema变化、没有新增pip包；继续使用R27已安装Numba的本地推理环境，缓存无需手工清空。4402升级仍由Claude负责，本轮未部署。

## 提交清单

| 提交      | 内容                                                                     |
| --------- | ------------------------------------------------------------------------ |
| `85e3833` | refactor(domain): isolate scoped application state access                |
| `7068d83` | refactor(domain): isolate material revision authoring                    |
| `205323d` | refactor(domain): isolate cloze exercise authoring                       |
| `ba983c5` | refactor(domain): isolate review answers and scheduling                  |
| `60277b8` | refactor(web): isolate the material library page                         |
| `48411d2` | refactor(web): isolate material overview and exercise selection          |
| `60e5b1f` | refactor(web): isolate preservation of cloze drafts                      |
| `67a8b5b` | refactor(web): isolate atomic transcript revision saving                 |
| `f8d6e05` | refactor(web): isolate the cloze editing workspace                       |
| `011f055` | refactor(web): isolate transcript processing actions                     |
| `6f28c73` | refactor(web): isolate transcript processing settings                    |
| `7f659c6` | refactor(web): isolate generated cloze preview                           |
| `9d35c22` | perf(runtime): remux browser-compatible video without encoding           |
| `e1ec3e4` | refactor(web): isolate transcript confirmation and stage transitions     |
| `6496535` | refactor(web): isolate cloze generation and scheme actions               |
| `50a2cd9` | fix(transcripts): persist explicit missing-translation review state      |
| `fd72e81` | perf(worker): copy compatible imported audio without re-encoding         |
| `f68fda1` | fix(domain): clear pending markers when translations are saved directly  |
| `246a927` | fix(server): queue uploaded video preparation instead of waiting in HTTP |
| `0abec8b` | perf(worker): reuse full-track acoustic features for partial alignment   |
| `a733e36` | perf(materials): avoid repeated CTC startup and VAD processes            |
| `3a2aa98` | test(web): cover queued video preparation in its shared task banner      |
| `cca4e9c` | fix(web): preserve translations through sentence split merge and undo    |
| `a0a93d9` | feat(web): resize review panels and synchronize a floating video preview |

`6408bd3`记录本验收文档和状态更新；最终验证过程中必要的更正另作提交，其交付hash以最终验证JSON的commit为准。独立拆分不修改测试断言；源码快照的check/相关单测、最终交付全量结果均保留外置日志。
