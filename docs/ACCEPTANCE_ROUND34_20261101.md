# 第34轮验收：worker 分派、生成阶段拆分与派生任务收尾

本轮以 `6852b7e` 为基线，不修改 schema（仍为 6）、前端、OCR/ASR 模型或权威数据格式。未操作 4402、`listening-4402`、`fe-claude`，未读取 secrets，未写用户真实数据目录。构建只在隔离目录进行。

## P1：类型穷尽的处理器注册表

`JobType` 是共享契约的闭合联合，`jobHandlers satisfies Record<JobType, JobHandler>` 使向 JobType 增加成员却漏注册时直接编译失败。持久化队列仍接收字符串以兼容旧任务，分派边界用类型守卫拒绝未知类型，错误文案仍为“不支持的任务类型”。目前有 19 种类型，align/generate 等本来共用流程的类型复用相应处理器。

`runOnce` 只登记必要维护任务、领取任务并进入通用执行器。执行器统一管理心跳、成功/失败、租约检查和清理；`derived_rebuild` 也通过同一注册表执行。处理器用 `JobContext` 按需读取文字配置、解析器、材料处理选项和进度回调；不需要材料配置的任务不再写相关 checkpoint。旧 checkpoint 的键、值和续跑读取方式保持。

## P2：明确的阶段边界与回归

拆分前先固定四种行为：`alignedRevisionId` 续跑不再次调用对齐器；`generatedOutput` 直接返回且不解析配置；编辑器分组不被重新解析改变；`useAI` 未配置时保留原中文错误。另加断言固定新对齐提交后原本也会出现的 `restore-alignment` 步骤。

生成流程分为校验源材料/版本、对齐、挖空生成；归纳汇总也移出 runner。校验结果、对齐后文稿及生成结果通过类型化输入输出传递；只有真正用于续跑的内容保存在 checkpoint。各阶段保留原错误、步骤键/标签、检查点散列输入和写事务范围。服务商配置在校验阶段读一次，避免阶段之间等待时配置变化导致同一任务使用不同配置。

审查中修正了两个拆分偏差：新对齐后漏报原有 restore 步骤，以及纯声学路径误报 ASR 时间戳步骤。共用执行器保留旧的 `needsReview` 真值语义；归纳错误缓存清理复用通用 checkpoint 操作。随后删除无人读取的中间 alignmentResult 字段、冗余文稿展开与未使用局部变量；清理时误移除仍使用的 parser adapter，类型检查已拦截，修正后才提交。

行数统计由 `node scripts/measure-worker-functions.mjs` 生成，按 TypeScript AST 统计非测试函数的首尾物理行，嵌套回调单独计数。原始结果在 `round34/functions-before.json` 与 `functions-after.json`。

`runner.ts` **1347→115 行**；`runOnce` **220→14 行**；原 `generate` **644 行**变为 30 行的阶段编排入口，具体阶段在独立模块。

| 排名 | 改前函数（行）                                  | 改后函数（行）                                  |
| ---- | ----------------------------------------------- | ----------------------------------------------- |
| 1    | subtitle-ocr.ts · subtitleOcr（946）            | subtitle-ocr.ts · subtitleOcr（946）            |
| 2    | runner.ts · generate（644）                     | local-transcription.ts · localTranscribe（340） |
| 3    | local-transcription.ts · localTranscribe（340） | local-transcription.ts · 匿名回调（285）        |
| 4    | local-transcription.ts · 匿名回调（285）        | local-transcription.ts · 匿名回调（273）        |
| 5    | local-transcription.ts · 匿名回调（273）        | url-import.ts · runUrlImport（273）             |

**全 worker 函数均不超过 150 行的目标尚未完成。** 本轮拆分的生成/分派函数满足该上限，但既有 OCR、ASR 和其他导入导出函数仍超过上限。具体余项：`subtitleOcr` 946 行、`localTranscribe` 340 行及其资源槽回调 285/273 行、`runUrlImport` 273 行、`libraryExport` 231 行、`importOcr` 213 行、`importLocal` 173 行、`commitProcessedRevision` 164 行。这些是活代码，不是可直接删除的重复段。

OCR 的抽帧/筛选/识别阶段共享取消、并发请求收尾和观察检查点；本地 ASR 的资源槽包含 emissions 准备与 close、音频清理；MinerU 导入要保持远端调用与恢复检查点配对，避免重试产生重复付费请求；导出共享临时目录、租约和 ZIP 提交；修订提交的全部版本校验和写入必须留在同一个事务。这些都存在可拆边界，但需要各自的类型化阶段结果及专门回归，不宜为了行数机械拆闭包、跨阶段传十余个局部变量。本轮没有把它们冒充已完成，后续可按 OCR、ASR、导入导出三个独立范围继续。

## P3：派生任务的正确性与调度

1. 注册表在 `stale` 时跳过增量钩子，因为首批会清空；`rebuilding` 和 `ready` 仍在源写事务中执行。测试覆盖 stale 期间修改后的最终全量一致，以及 rebuilding 游标前写入只计一次。
2. `calculateDerivedProgress` 是唯一算法：每个注册投影百分比取平均并向下取整，stale=0、ready=100。503 与任务上报都调用它。每个进行中投影保存百分比高水位，来源总数增长不会使百分比回退；复用现有 cursor 字段的带版本封装，不新增表或列，读取兼容第33轮的裸游标。业务投影收到的仍是原始游标。
3. 每批最多 25 个来源行。批间检查任何其他 queued 任务，存在则保留已提交游标、将维护任务重新排队并释放 worker。普通 URL 导入的确定性测试证明：第一批后排入，下一次领取就是该任务。跨进程本地推理资源租约仍保留。真实进程首轮发现仅用 setTimeout(0) 让出事件循环仍出现独立服务端 enqueue 写锁饥饿：客户端5秒超时，服务端记录 database is locked；不是单纯的队列排序问题。增加未完成批次间10ms写锁空档，并保留同连接精确25/50测试、增加独立 Node/Runtime 连接的回归。跨进程测试的 stdin 由测试端在发完命令后关闭，避免子进程正常工作后仍占着输入句柄。未增加 busy_timeout 或改 schema。失败现场在 round34/failed-lock/ 和 process-data/。
4. 维护任务只上报一个 `progress.steps` 步骤，键 `derived_rebuild`，标签“整理历史记录”，`completedUnits`/`totalUnits` 为各投影来源行数之和，`unitLabel` 为“条”；百分比仍按第2项平均值，不能从来源总数另算第二种百分比。不增加契约字段，不改前端。
5. 新维护任务成功提交的同一事务内移除其他已成功维护任务；失败和排队任务保留。cancel、stop、delete API 一律返回 409、`system_task` 和中文说明，失败任务仍可 retry。底层 worker 关闭时的重新排队不走用户取消接口。
6. 统计重建的查询/计数语句按数据库连接缓存；删除 `readMeta` 不可能的 undefined 分支和 `emptyMeta` 未使用的 state 参数。
7. 让路后真实生成任务暴露旧依赖：弱词选择只使用错词来源，却经完整 getErrors 读取未就绪的 relatedGroups，导致被领取后失败。内部读取显式省去相关分组，筛选、顺序、默认100条分页、weakTerms及挖空算法不变；默认公开读取仍要求完整分组就绪。领域和真实存储 worker 回归分别验证默认仍报整理状态、stale 时能生成且弱词与 ready 时一致。第二轮探针的失败任务和已完成重建副本保留在 process-data-v2/；21ms领取不能充作该轮任务成功的证据，最终完整成功使用第三轮数据。

## 真实进程与逐字段比较

证据在 `~/claude-scratch/round34/`。从第33轮的 40k 最坏 fixture 只读 `VACUUM INTO` 新副本；该源已含上一轮新增作答，所以实际有 40,001 次作答。隔离镜像只改一条已纳入分析指纹的注释，使用正式 `pnpm start` 在 127.0.0.1:4405 启动。开始重建后通过真实 API 排入本地规则挖空生成任务，不调用外部服务。领取延迟使用持久化 `run_started.at - createdAt`，不把浏览器轮询观测延迟当任务等待。

最终成功探针：`process-probe-v3.mjs`、`process-report-v3.json`、`process-v3.log`；生产源码为 `4f83889`（此后仅增加验收文档与统计工具），隔离镜像额外加指纹失效注释。第三轮全部断言通过，正常 SIGTERM 退出，无 SIGKILL，4405 已释放，日志无未预期异常。

| 指标                                       |                            实测 |
| ------------------------------------------ | ------------------------------: |
| 正式 pnpm start 到 health（含 pnpm CLI）   |                         4.615 s |
| 普通生成任务创建到 run_started             |                       **23 ms** |
| 同一生成任务创建到成功                     |                      **757 ms** |
| 新生成结果                                 | 300 个挖空，比例 0.2，succeeded |
| 重建首次进度到成功（含让路及普通任务执行） |                   **128.482 s** |
| 启动到三项全部 ready                       |                       133.972 s |
| 成功维护任务保留数量                       |                           **1** |
| 维护步骤数量                               |                           **1** |
| 最终 completedUnits / totalUnits           |              109952 / 109952 条 |
| cancel / stop / delete 真实 API            |             均 409，system_task |

没有把本轮重建说成提速：第33轮执行阶段73.206秒，本轮128.482秒；10ms批间空档增加后台时间，换取跨进程正常写入和用户任务响应。两个样本并非严格同源对照（本轮有上一轮新增作答、本轮新生成300个blank），也没有把全部差值归因于10ms。按批数，等待本身约占44秒，其余仍包括分析、数据库、进度持久化与调度。本轮没有调大 SQLite busy_timeout 或 API 超时掩盖问题。

最终副本有 target_evidence 28,950、history 来源41,001、statistics 来源40,001。再以只读 VACUUM 复制这一份已包含新生成练习的源数据，强制 invalidateAll、以每批50行完整重建：2,202批、56.1006秒。这是直接驱动注册表的 oracle，不包含正式worker的10ms空档，不能拿来代替正式后台任务耗时。

`oracle/rebuild-and-compare.mts` 与 `oracle/full-rebuild-v3/oracle-result.json`：比较 `/stats`、`/error-groups`（3001组）、`/errors` 前三页（每页100条），共5份数据响应，逐字段差异 **0**。只忽略JSON对象键顺序，数组顺序和标量必须完全相同；传输信封requestId不属于数据响应。另有单元回归验证 rebuilding 时的新作答只计一次，以及来源总数增长时进度不回退。

## 验证、提交与部署

每个生产代码检查点都先以暂存树创建隔离快照，执行 `pnpm -s check` 和完整 `pnpm -s test`，全绿再提交；无合并多个职责的一次性大提交。原始检查日志在 `round34/checkpoints/`，提交树与验证树对应关系在 `round34/commit-verification.json`。结构拆分提交没有修改既有测试断言，只调整必要的构造签名；新增断言在拆分前单独提交。

最终生产源码完整单测：181文件、1092通过、2既有跳过；Python `unittest discover -s scripts -p 'test_*.py'` 69通过。根目录最终检查与完整单测原文在 `round34/check-final.log`、`tests-final-green.log`，最终暂存树和退出码在 `root-final-checks.json`。完整浏览器只在准确最终提交的隔离worktree运行，结果由下述外部验证文件记录，不把前面检查点、定向测试或中间失败探针当成交付全绿。

最终准确提交、隔离 `pnpm build && pnpm exec playwright test` 的退出码、无重试完整结果及根目录/镜像源码 SHA256 核对写入 `~/claude-scratch/round34/final-validation.json`。只有 commit 等于交付 HEAD 且 overallExitCode=0 才交付；外部验证文件不进入仓库。

部署由 Claude 负责，本轮没有升级 4402。schema 仍 6，无新 Python/模型依赖。应将 server 和 worker 一起构建部署并正常重启，勿混用新旧版本进程；统计投影源码变动会按既有自动指纹规则触发一次后台整理，用户任务优先。观察处理任务页只有一个“整理历史记录”步骤，完成后仅保留最近一个成功维护任务。原始数据与逻辑备份格式不变。
