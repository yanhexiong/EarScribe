# 第35轮验收：OCR/ASR 阶段资源所有权与重建调度

基线为 `90bec96`。本轮不改前端、schema、识别模型或识别参数，不操作4402和他方worktree，不读取secrets。构建只在隔离目录；真实识别和40k实验均在 `~/claude-scratch/round35/` 副本进行。

## P1：先固定行为，再拆分

测试先行提交 `5af84ef` 固定ASR取消期间的请求收尾、emissions关闭、临时音频删除、模型/CPU租约释放，以及进度键/标签/单位。审查将取消触发点放到对齐请求实际开始之后，避免只验证调用前取消。

另发现实际清理缺口：创建临时音频后、进入原try/finally前，hasPreparedEmissions缓存探测可能抛错。旧代码会遗留clip.wav；失败回归证据在 `asr-cache-probe-before.log`。该错误路径以独立修复处理，不混入结构拆分，也不宣称错误路径清理行为完全不变。

ASR依次拆出识别协议、文本准备、对齐投影、持久化和资源所有者；OCR依次拆出修订持久化、字幕对齐和有界抽帧/筛选/识别流水线。每一步将新模块与接线放在同一提交，先读完整diff，再以暂存树隔离运行check及全部单测，不将无调用的草稿模块提交。

最终OCR入口是资源所有者，保留输入/版本捕获、租约取消计时器、已保存输出短路、声学准备的获取及finally清理；138行的runSubtitleOcrPipeline只编排各借用资源的阶段。ASR由108行的transcribeWithLocalResources统一持有clip/emissions/worker，模型和CPU租约回调只调用该所有者。主入口跨finally的异步调用显式await。取消与失败回归验证并发识别已收尾、临时文件清理、资源槽释放、观察检查点不重复识别，以及进度键/标签/单位不变。

| 原函数/回调（AST含首尾行） | 拆分前90bec96 | 拆分后575be5f |
| -------------------------- | ------------: | ------------: |
| subtitleOcr                |           946 |            61 |
| localTranscribe            |           340 |            89 |
| ASR模型资源槽回调          |           285 |            34 |
| ASR CPU资源槽回调          |           273 |            22 |

AST脚本排除测试、单独统计嵌套回调；证据functions-before.json、functions-after.json、target-functions-after.json。全worker当前最长10个函数如下；仍有5个既有导入/导出/处理函数超过150行，本轮按约定不拆，没有新增超过150行的worker函数。新增文件均小于600行。

| 排名 | 函数                       | 文件:起始行                                     | 行数 |
| ---- | -------------------------- | ----------------------------------------------- | ---: |
| 1    | runUrlImport               | apps/worker/src/url-import.ts:200               |  273 |
| 2    | libraryExport              | apps/worker/src/library-export.ts:21            |  231 |
| 3    | importOcr                  | apps/worker/src/ocr-import.ts:79                |  213 |
| 4    | importLocal                | apps/worker/src/local-import.ts:108             |  173 |
| 5    | commitProcessedRevision    | apps/worker/src/process-material.ts:62          |  164 |
| 6    | `<callback>`               | apps/worker/src/process-material.ts:79          |  146 |
| 7    | prepareSubtitleKeyframes   | apps/worker/src/subtitle-keyframe-plan.ts:29    |  145 |
| 8    | runSubtitleOcrPipeline     | apps/worker/src/subtitle-ocr-pipeline.ts:40     |  138 |
| 9    | reprocessMaterial          | apps/worker/src/process-material.ts:227         |  129 |
| 10   | collectCaptionObservations | apps/worker/src/subtitle-ocr-observations.ts:42 |  110 |

ASR额外先补一条保存顺序回归：挂起异步测速落盘期间，worker/临时音频/CPU槽都必须还在，保存输出检查点后才释放。审查退回了直接return Promise的提取写法，改为return await，防止finally提前执行。

回归测试另暴露第34轮队列测试的时序假设：同一毫秒创建的维护任务和生成任务可先领取维护任务，原测试只调用一次runOnce后断言生成完成。改为复用现有runAuditTask等待指定任务终态，原有业务断言不变，独立提交。

拆分前连续两次实测使用相同CPU预算、模型和完整545.011秒画面（音轨545.280秒）：OCR 222.198/238.292秒；30秒small.en ASR 14.613/13.160秒。基线重复的文本、时间、置信度精确一致，OCR还比较全部保存的逐帧识别结果，差异0。耗时仅作运行记录，不把模型基线期间其他检查的影响当作识别提速证据。输出比较保留数值与数组顺序，只剔除生成ID、路径、版本和审计时间等非识别字段；模型输入另行核对。新修订OCR108句、ASR6句，不把revision scope带入的来源句子误计为新输出。

脚本与原始结果：`inference.mts`、`export-semantic.py`、`before-ocr-{1,2}.json`、`before-asr-{1,2}.json` 及 `*-semantic.json`。

真实复验源提交575be5f，before源为90bec96；CPU预算8，使用同一视频、模型、输入范围、3个OCR worker×2 intra线程与1个解码线程，未调用云服务。拆前两次基线也先做相同的精确比较，差异0。

| 本地真实任务       | 拆前1，秒 | 拆前2，秒 | 拆后，秒 | 新修订结果与拆前比较                              |
| ------------------ | --------: | --------: | -------: | ------------------------------------------------- |
| 完整视频A OCR      |   222.198 |   238.292 |  252.240 | 108句、108条译文；文本/时间/置信度与任务输入差异0 |
| small.en，30秒音频 |    14.613 |    13.160 |   13.443 | 6句；文本/时间/置信度与任务输入差异0              |

新旧均生成needs_review修订。OCR每次均识别774个关键帧、1548张图，模型/检测调用数与并发预算一致；拆后实跑比两次基线慢14–30秒。已有profile显示差额主要位于模型调用墙钟（180.112/195.112→210.014秒），画面阶段207.849/223.867→237.489秒，阶段外尾程14.350/14.425→14.751秒；采样位置数、关键帧数和模型调用量没有增加。未另测宿主调度/负载的因果，不把这次结构重构说成OCR提速，也不以波动为理由放宽正确性比较。

证据：after-source.json、after-ocr/after-asr.log及JSON、两份semantic与comparison文件。识别比较去掉生成ID、文件路径和审计时间等非识别元数据，保留所有文本、时间、置信度与数组顺序；job.input另行精确比较。包含逐帧/补充观察/词框检查点，比较结果为0差异，没有使用浮点容差。

资源审查另定位OCR既有借用问题：对齐函数无条件删除acoustics.clip.path，可能删掉由声学准备持有的规范化音频缓存。单独修正为只清理本函数clipAudio创建的文件；借用文件交还原有close生命周期。与ASR缓存探测失败漏删临时音频一样，归为有证据的清理修复，结构拆分保持识别行为。

## P2：持锁测量、吞吐与公平

测量使用40,001次作答副本，正式pnpm start/4405运行server与worker两个进程；独立进程每200ms通过PATCH /daily-plan/settings提交真实写入，使用expectedVersion且每次交替修改分钟数。每次记录完整HTTP延迟（包含锁等待和请求处理），并保留失败与错过采样槽，不能以成功请求子集隐藏超时。SQLite记录BEGIN返回后的持锁时间到COMMIT完成；BEGIN等待另记；仅隔离镜像插桩，生产源码不打印SQL或学习数据。

基线90bec96：137.772秒，4389批，634/634次HTTP200；写入p50/p99/最大11.979/633.677/2535.953ms，错过55个200ms槽。批次持锁p50/p90/p99/最大7.806/51.192/92.448/179.615ms；批次持锁总计87.260秒。每批一次IMMEDIATE重建、一次DEFERRED状态读、一次DEFERRED进度读、一次IMMEDIATE进度写，另外三次DEFERRED用于租约/队列/推理槽检查；批外18次IMMEDIATE为心跳、领取和完成记账。固定睡眠理论合计43.89秒；任务进度写持锁2.279秒。

基线证据 `baseline-valid-1/baseline-report.json`、`write-samples-in-rebuild-window.jsonl`。先前URL/版本参数错误的404/400测量无效，另存attempt目录，不纳入基线。有效基线末尾runner未正确传writer.pid导致停止服务后追加连接失败；以上634条全部属于重建完成时刻之前，按明确cutoff筛选保留，未把停止后的样本混入统计；后续runner已改为先停止并等待writer退出，再停止服务。

第一版调度（7e26bd5）的完整候选实测83.982秒，3420批，88次进度回调，批次持锁p50/p99/最大26.032/38.601/125.684ms；每批只拿一次写锁。但326次真实写入虽然全200，p50/p99/最大为12.819/1135.070/2038.750ms，错过94个槽，p99比基线更差。不能因吞吐达标就宣称公平性达标；继续跟踪服务端BEGIN等待。

调度参数：目标持锁30ms，批大小1–50，批量调整系数限制在0.5–1.25，增量向上、减量向下取整，使批大小1也能恢复；投影阶段切换时回到25。让路为前批持锁10%，下限5ms、上限20ms；2ms下限实测未通过原有跨进程入队回归，5ms通过。进度每秒一次，阶段开始/结束和最终就绪强制上报，在同一批事务提交；同连接中途取消时跳过已失效任务的进度写入，仍保留已完成游标。确定性测试注入40ms批次时长，在释放后5ms让路回调里由第二个真实SQLite连接写入，不用机器速度断言250ms；实际HTTP p99另由正式双进程测量验证。

追加10秒定向诊断：33次真实写入全部200，服务端BEGIN等待p50/p90/p99为18.322/529.216/1229.964ms，写事务本身持锁p99仅4.966ms；同期worker批次持锁p99为67.689ms。这确认尾延迟来自等待写锁而非路由内计算，并支持“默认busy重试错过短空档”的判断；不能把BEGIN等待算作某个worker批次持续持锁。

同一前缀阶段再以副本测试1ms短间隔BEGIN等待（仍为原5秒总预算）：10秒内50/50写入成功、0错过槽，HTTP p99为83.494ms，BEGIN等待p99为33.610ms，事务持锁p99为6.001ms。支持仅调整锁获取重试的方式，而不是再增加所有批次的固定空等。

实现为独立sqlite-write-admission模块：只对外层IMMEDIATE事务暂设busy_timeout=1，遇errcode5时按1ms间隔重试，总期限取当前PRAGMA值，拿锁后或失败时还原原值；非BUSY（包括LOCKED）、timeout=0、DEFERRED和嵌套事务保留原语义。预编译PRAGMA语句每次读取当前值，不缓存会过时的配置值；迁移仍使用原先专用长预算机制。确定性测试覆盖deadline/原错误身份/非BUSY不重试/0预算，以及两个真实连接的让路和配置还原。

最终正式双进程复测使用提交f19f690和相同40,001次作答源副本（3353批），得到：

| 指标                                      | 原实现90bec96 | 仅调度7e26bd5 | 最终调度＋写锁获取f19f690 |
| ----------------------------------------- | ------------: | ------------: | ------------------------: |
| 重建总时间，秒                            |       137.772 |        83.982 |                **81.335** |
| HTTP写入p50，ms                           |        11.979 |        12.819 |                    13.097 |
| HTTP写入p99，ms                           |       633.677 |      1135.070 |                **37.322** |
| HTTP写入最大，ms                          |      2535.953 |      2038.750 |                    69.741 |
| 成功/全部请求                             |       634/634 |       326/326 |                   407/407 |
| 错过200ms采样槽                           |            55 |            94 |                         0 |
| 批次持锁p50，ms                           |         7.806 |        26.032 |                    25.509 |
| 批次持锁p90，ms                           |        51.192 |        31.270 |                    31.282 |
| 批次持锁p99，ms                           |        92.448 |        38.601 |                    36.507 |
| 批次持锁最大，ms                          |       179.615 |       125.684 |                   120.819 |
| 批次数                                    |          4389 |          3420 |                      3353 |
| 核心写锁次数/批（不含低频心跳/领取/完成） |             2 |             1 |                         1 |
| 进度回调数                                |          4389 |            88 |                        85 |

最终服务端PATCH等锁p50/p90/p99/最大为7.830/25.828/31.726/64.754ms，持锁p99为1.412ms；worker BEGIN等待p99为0.046ms。批次之外仅16次IMMEDIATE记账事务，无独立状态/进度事务。两个目标均在本机该fixture上达到；这些是实测分位数，不是所有任务/机器的硬实时保证。

证据：`final-candidate-run/baseline-report.json`、`write-samples.jsonl`；root重新解析全部407行并复算nearest-rank分位数，状态均200、p99与报告一致。正式启动器停机正常、4405释放，无强杀和worker错误。测量期间本轮没有并行运行模型或单测，未控制宿主其他用户进程。

强制全量oracle使用未插桩f19f690源码，在最终数据的另一个VACUUM副本上invalidateAll并重建全部注册投影，状态均ready。统计、全部3001个分组、errors前三页各100项逐字段差异**0**；对象键顺序不计，数组顺序与所有标量精确比较。证据 `final-oracle/oracle-result.json`、`oracle-data.json`。oracle的56.551秒是无HTTP探针、无让路调度的正确性运行，不冒充后台吞吐成绩。

补充比较全部错题：先用TypeScript源码直接打开候选副本时，构建注入指纹与源码运行指纹不一致，就绪防护立即停止，现场保留在final-oracle/all-errors。随后使用**原实测编译产物**和新的VACUUM副本，在4405确认相同指纹和ready状态，再与未插桩oracle逐页比较。双方3001条、31页，含所有relatedGroups逐字段差异**0**；没有篡改版本或跳过就绪检查，也没有为扩展对比重建数据。证据final-oracle/all-errors-binary/comparison-result.json及完整两份响应数组；临时启动器已正常停止。

性能测量源提交f19f690与识别验证源575be5f的四个P2生产模块SHA256全部一致，记录在after-source.json；后续提交只补验收与AST报告，不把其他源码当成实测版本。

## P3：503调查与下一步协议选择（本轮未实施）

前端 `use-derived-rebuild-refresh.ts:11` 在rebuilding且未loading时每2秒重试，离开/状态变化时清理计时器；dashboard.tsx:57-60和errors.tsx:85-88都使用该hook；http-api.ts:340-348保留derived_rebuilding错误码，两页收到它会先清掉不完整数据。统计请求属于今日Dashboard，并非独立统计页。巡检脚本 `~/claude-scratch/ltt-test/scripts/check-entries.mjs` 本轮只读：它将每个URL含 `/api/` 且状态>=400的响应永久计入本次导航的问题列表，第19-25行监听的是response和pageerror，没有监听console.error。服务端error-handler.ts:86-87将DerivedNotReadyError映射为503。networkidle后再等500ms，后来恢复200也不会删除之前503。因此37/38不能单凭这一项判断前端没有恢复。

| 方案                     | 前端/契约                                                                                               | 缓存                                                                                  | 测试与巡检                                                                                |
| ------------------------ | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| A：维持503               | 现有错误判别与2秒重试保持；开发者工具仍显示网络错误                                                     | 临时不可用语义成立；宜显式no-store，可用Retry-After表达重试提示                       | 保留503断言；若日后改巡检，必须仅区分derived_rebuilding，不能忽略所有503，并确认最终ready |
| B：200与就绪判别联合类型 | 三个接口与客户端同步声明ready/data和rebuilding/progress分支；重建时不能冒充空数组或零统计，继续自动刷新 | 对rebuilding明确no-store，避免将进度作为成功内容缓存；个人读模型ready响应也宜no-store | 更新契约/接口/客户端/e2e的重建fixture；巡检不能仅凭200通过，还需检查重建状态及最终就绪    |

**建议下一轮联合采用B**，将预期维护状态纳入显式业务响应，而不是仅翻转HTTP状态码。本轮不实施、不修改巡检脚本或apps/web。A同样是有效的暂不可用表达；[RFC9110 §15.6.4](https://www.rfc-editor.org/rfc/rfc9110.html#name-503-service-unavailable)定义503并允许Retry-After；200的缓存行为需按[HTTP缓存规则](https://www.rfc-editor.org/rfc/rfc9111.html#name-storing-responses-in-caches)明确控制，不能假设浏览器不会缓存重建响应。

## 提交记录

以下每笔均有匹配提交树的独立check及全量单测记录；最终文档提交同样验证，哈希见外置commit-verification.json。

| 提交    | 单一职责                                                               |
| ------- | ---------------------------------------------------------------------- |
| 5af84ef | test(worker): pin local ASR cancellation and resource cleanup          |
| 3e9df8a | test(worker): await the intended job when maintenance shares the queue |
| b4c370b | fix(worker): clean the audio clip when emissions cache probing fails   |
| 92d8daf | test(worker): pin OCR phase cancellation and observation recovery      |
| 6c3d791 | refactor(worker): isolate local ASR recognition protocol               |
| a3af02a | refactor(worker): isolate OCR revision persistence                     |
| 5e265ee | refactor(worker): isolate local transcript preparation                 |
| 7378d59 | refactor(worker): isolate local transcript alignment                   |
| 91ead1d | refactor(worker): isolate subtitle acoustic alignment                  |
| 1d62d37 | test(worker): pin ASR save-before-cleanup ordering                     |
| 0a7415d | refactor(worker): isolate local transcript persistence                 |
| 7e26bd5 | perf(worker): coalesce rebuild commits and adapt writer yields         |
| 99eae07 | refactor(worker): isolate OCR frame pipeline stages                    |
| 111f6b1 | refactor(worker): scope local ASR resources to one owner               |
| b2beb28 | fix(worker): preserve borrowed acoustic audio during OCR alignment     |
| 737b456 | refactor(worker): isolate OCR observation checkpoints                  |
| d8c3233 | refactor(worker): isolate subtitle aggregation evidence                |
| f19f690 | fix(storage): retry write admission within the configured wait budget  |
| 242bd49 | refactor(worker): isolate OCR performance checkpointing                |
| faa616c | refactor(worker): isolate subtitle transcript preparation              |
| edef993 | refactor(worker): isolate OCR source validation and version capture    |
| 575be5f | refactor(worker): separate OCR resource ownership from pipeline stages |
| 13de1ea | chore(worker): report the ten longest production functions             |

## 验证与部署

源码检查和完整单测在每笔暂存树独立执行；当前生产代码与AST工具提交的完整Vitest原文为185 files passed、1120 passed / 2 skipped，Python为Ran 69 tests / OK。最终文档提交再运行根目录check、完整单测和Python，记录root-final-checks.json。最终HEAD单独在隔离worktree执行pnpm build与全量Playwright，结果和源码SHA256由外置final-validation.json给出；最终回复只引用实际退出0的记录。

部署：schema仍为6，不需要数据库迁移、模型下载或Python依赖更新。部署最终交付HEAD并正常重启server/worker；OCR/ASR进度和checkpoint键不变，已保存结果与观察检查点可继续使用。4402、listening-4402、fe-claude和现有升级备份未操作。根目录dist不构建；本轮所有实测服务只用127.0.0.1:4405，均已停止。

下一轮范围保留导入/导出与commitProcessedRevision长函数；P3的200+显式重建状态需要前后端联合修改契约、客户端和测试，本轮只提供方案。

每笔提交的暂存树检查/单测证据在 `round35/commit-verification.json`；准确最终HEAD的隔离构建、完整无重试Playwright和源码SHA256记录在 `round35/final-validation.json`。只有交付commit一致且整体退出0才交付；不把中间检查、局部通过或旧提交结果当作最终全绿。
