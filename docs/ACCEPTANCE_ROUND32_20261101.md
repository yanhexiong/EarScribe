# 第32轮验收：统计读模型、对齐记录修复、分析器指纹（2026-11-01）

本轮基线为 `c33f6b5`。只使用 `~/claude-scratch/round32/` 内的数据库副本；`ltt-test` 经只读 `DatabaseSync` + `VACUUM INTO` 复制，没有读取或复制 secrets，没有写用户真实数据目录，没有操作 4402 或其他人的 worktree。构建与浏览器全量验证只在隔离目录执行。

## P1：统计口径与实现

`GET /api/v1/stats` 的全部业务字段如下。所有时间比较均沿用原实现的 ISO 字符串闭区间比较，不新增时区、日历分桶或新的统计定义。

| 字段                            | 原有定义                                                                                                                                  |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| learnerId                       | 查询指定的学习者；HTTP 默认 local                                                                                                         |
| from / to                       | 可选闭区间边界，未提供时返回 null；适用于作答 submittedAt 和观察 observedAt，各按自己的时间筛选                                           |
| submittedBlankCount             | 学习者在区间内各 attempt 的 outcome 数；同一次作答/blank 有已作废观察时排除该 outcome；缺少 blank/segment 仍计数                          |
| correctBlankCount               | 上述 outcome 中 isCorrect 为真的数量                                                                                                      |
| wrongBlankCount                 | 上述 outcome 中 isCorrect 为假的数量                                                                                                      |
| unansweredBlankCount            | 错误 outcome 中 state 不是 answered 的数量；空提交、跳过保持原规则                                                                        |
| distinctErrorObservationCount   | 学习者在区间内未作废、未删除观察的不同“attemptId（否则 reviewAttemptId）+ blankId”数量                                                    |
| independentSuccessCount         | 等于 correctBlankCount；现有字段名不表示不同语境去重成功数                                                                                |
| dueReviewCount                  | 学习者 status 不为 suspended/archived 且 dueAt <= 当前时间的复习卡数量；不受 from/to 影响                                                 |
| errorFormCounts[tag]            | 每个活跃观察的最新分析中 status 不为 rejected 的错误形式；同一观察同 tag 只计一次；版本相同取原位置最前的分析                             |
| causeCounts[tag]                | 每个活跃观察最新分析中 status 为 confirmed 的学习原因；同一观察同 tag 只计一次                                                            |
| errorFormOpportunityCounts[tag] | 未作废 outcome 对应挖空的期望答案机会类型数量；有 blank 和 segment 才参与，按 outcome 数加权，包括正确和未答 outcome；保持原词性/词元规则 |

响应没有额外的“每天”数字；日期窗口由 from/to 表达。空计数 map 保持 `{}`，不补造零值键。

## P2：对齐记录的证据与修复规则

副本有3条对齐记录，共240个 cue（123 + 113 + 4）。前两条使用引擎生成的 `subtitle-N` 标识，缺少可追溯的旧文本、旧序号文档，不能证明由哪一次保存造成，不能拿当前修订文本或 cue 数组下标反推。第三条有 documentId 相同的旧解析文档，继续逐项核对唯一序号、完全相同文本及正长度时间重叠。

修复只在同一修订中查找；不做模糊匹配、trim 或文本归一化。缺少可证明的序号/文本/有效时间，或者零匹配/多匹配均标为过期。后续写入校验 active cue 的 segmentId 必须属于指定修订。过期 cue 保留原证据供追查，不作为有效句子/单词对齐使用。

## P3：自动分析器指纹

版本格式为 `target-evidence-v2:<SHA256>`，输入包含已安装依赖版本及目标证据源码内容（换行规范化，按确定的码点顺序排序）。当前安装版本：compromise 14.17.0、dictionary-en 4.0.0、nspell 2.1.5、diff 9.0.0、fastest-levenshtein 1.0.16。源码模式计算一次；tsup 将同一值注入 server/worker。没有时间戳、绝对路径或构建机器信息参与哈希。

改版本字段后原缓存未命中并重新计算的回归已覆盖。最终源码指纹、迁移/修复报告、性能与完整验证结果见本轮后续记录及外置原始证据。

## 最终读模型与测量

`statistics_attempt_outcomes` 是可重建的派生表，键为 `(attempt_id, outcome_position)`，保留重复的同 blank outcome；只存学习者、提交时间、blank、正确标志、作答状态、机会类型。学习者/日期和 blank 有索引。`statistics_projection_meta` 保存 dirty 标志及分析器指纹；没有加入逻辑备份的 state/records。版本变化、初始化、逻辑恢复会在事务内重建；无投影适配器的存储写入只标脏，不冒充有效数据。损坏或未就绪的投影被读取器拒绝。

正常作答及目标变更通过独立 `statisticsProjection` 生命周期与 history 在同一个 SQLite 写事务执行，失败时主行、派生行、元数据共同回滚。复习卡、观察标签和作废状态直接 SQL 聚合，保持读到最新值，无须复制进新的计数表。`/stats` 不装配 attempt entity，不调用目标语言分析；内存领域测试仍保留原纯 `deriveStats` 作为语义参照。

只把原读取换成 JSON SQL 聚合的中间方案仍约 0.6 秒：其中 attempt JSON 展开与聚合 304–325ms，另有证据输入/签名读取。该方案没有保留。最终路径直接聚合派生行；每次读取的 TEMP invalidation 集合清空重建，只在连接内存在，不是持久缓存。

基准：200材料、30,000句、28,650挖空、40,000作答、3,000错误观察/学习项/复习卡、1,000复习记录。一次预热后取后三次中位数；HTTP使用 Fastify inject，包含服务端响应序列化，不包含浏览器网络传输。

| 数据/指标                      |              c33f6b5 本轮重测 |                    新版 | 结果                                   |
| ------------------------------ | ----------------------------: | ----------------------: | -------------------------------------- |
| 40k 热态 `/stats` 中位         |                     1738.92ms |                 95.12ms | 下降94.53%，小于300ms                  |
| 40k 热态三次                   | 1690.25 / 1738.92 / 1744.41ms | 96.58 / 95.12 / 95.01ms | 不使用整页结果缓存                     |
| HTTP响应大小                   |                      390bytes |                390bytes | DTO不变                                |
| 测试项目首次 `/stats`          |                       24.98ms |                 20.17ms | 单次，不当作稳定吞吐比较               |
| 测试项目 v4→v5 启动            |                             — |               1594.51ms | 包含迁移、派生初始化                   |
| 40k v4首次升级且分析器指纹变化 |                             — |             60,943.13ms | 含备份、证据重算和统计回填，不是热请求 |
| 已填好40k投影的后续启动        |                             — |                226.63ms | 不再扫描所有attempt重建                |

插桩暖态主要 SQL：作答/机会汇总约37–39ms、观察/最新标签约47–53ms、复习数量约3.7–5.1ms、失效集合约4.3–5.3ms；主查询返回1条机会汇总、2条观察汇总、1条复习计数，而不是40k作答对象。插桩值与独立非插桩HTTP样本分开记录。

正确性：`stats-parity.mts` 与 `compare-stats.py` 对两份数据分别比较默认、from、to、双边界、未来空区间、过去空区间，**12个响应逐字段差异0**；不是只比较总数。源文件、响应JSON和 `stats-comparison.json` 留在 `~/claude-scratch/round32/`。首次升级遇到分析器版本变化需要重算语言证据，大历史启动明显慢于暖启动；准确冷启动为60.943秒，原始记录见 `cold-final40/cold-start.json`，不把它写成95ms。

原始耗时：`before-bench40/timings.json`、`stats-after-bench40-v5/timings.json`、`stats-after-real-v5/times.json`、`stats-profile-sql-final/profile.json`。

## 修复真跑、迁移和旧备份

- 独立只读命令：`pnpm exec tsx scripts/audit-alignment-records.ts <数据库文件>`。不执行写入；JSON包含逐cue原因、候选数，可重关联项还记录原文档ID、序号、完全相同文本判定及两个时间区间，不输出句子正文。
- `alignment-dry-run.json`：3修订、240cue，**重新关联4、过期236**。236条原因均为缺少可证明的来源；没有拿当前修订反推旧文稿。新写入还覆盖其他修订的真实合法segmentId拒绝测试。
- `alignment-execution.json`：实际v4启动升级、自动v4备份存在，结果为4个有效cue、236个完整过期cue，悬空active cue为0；二跑变更0，第二次启动额外备份0。原cue的偏移、状态、置信度和证据都保留。仅有未匹配文本的旧引用也以 `expiredUnmatchedText` 保留，不丢失旧ID。
- 最终迁移/旧ZIP导入完整报告在 `migration-acceptance-2026-10-31T20-23-33-884Z/migration-acceptance.json`：schema4→5，备份的schema仍4；1490条state_rows、1条state_meta、56条非对齐records、908条payload及既有history表的数量和SHA256完全相同，只有3条alignment记录内容按规则改变。统计派生行可重建；target_evidence清空后222个请求/222条结果补齐。
- 2026-10-23旧逻辑备份导入成功：4材料、393句、2挖空、1作答；127个旧cue变成4个有效、123个过期，恢复前备份生成，两个挖空的目标证据补齐。派生统计在恢复事务里自动重建，不依赖ZIP里存在新表。
- 原使用方是复习播放：词级cue找不到时旧代码静默退回句子范围。现在只对实际选中的当前/祖先对齐范围显示过期提示，排除这些范围的词级证据；保留可用的句子范围播放。提示内只有“重新对齐”，进入校对工作区，由用户明确开始任务。生产OCR/文本处理写入先映射到已提交句子ID；未改识别或声学算法。

## 指纹、截图与完整验证

最终源码指纹示例：`target-evidence-v2:429eb2b3d68066bca6fed18c493d53c6b38b75724bb86879fc539890113e4324`。统计投影源码也纳入指纹，避免只改投影分类而继续使用旧派生值。依赖版本字段变化导致缓存未命中的单元回归通过；打包重复性报告与最终server/worker常量核对放在scratch，不依赖构建时间。

过期提示截图使用 `page.route` 明确模拟，不把模拟页面称作数据库修复的实拍。修复本身以上述真实副本报告验证。截图与无溢出/控制台检查清单位于 `~/claude-scratch/round32/shots/`，脚本为 `~/claude-scratch/round32/scripts/capture-expired-review-mock.mjs`，1440×900和390×844各一张。

| 检查                                               | 结果/原始证据                                                                                                                                                                         |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 根目录 `pnpm -s check`                             | 通过；四条boundary均OK，见 `round32/check.log`                                                                                                                                        |
| 根目录 `pnpm -s test`                              | 173文件，1059通过、2既有跳过，见 `round32/tests.log`                                                                                                                                  |
| Python                                             | `Ran 69 tests ... OK`，见 `round32/python-tests.log`                                                                                                                                  |
| schema迁移提交独立worktree                         | cdf0a36：check通过，167文件1035通过、2跳过；worktree已删除。首轮仅根依赖symlink漏映射worker子路径导致15个suite导入失败，补全workspace依赖映射后完整通过，没有改测试或加重试           |
| 最终隔离 `pnpm build && pnpm exec playwright test` | 准确交付SHA、两命令退出码、原文摘要、源码SHA256核对全部记录在 `~/claude-scratch/round32/final-validation.json`；该JSON是本条的最终验证记录，只有整体退出0且commit与交付HEAD相同才交付 |

未构建根目录dist；server/worker哈希前后核对记录为 `root-dist-before.sha256` 和 `root-dist-after.sha256`。浏览器验证端口4319，截图服务仅127.0.0.1:4405且结束后停止。未触碰4402、listening-4402、fe-claude；没有云端模型调用。

## 部署与后续

本轮需要升级到schema5。升级前自动生成 `<dataDir>/migration-backups/*.v4-*.sqlite`，迁移失败事务回滚并报中文错误。v4旧程序会拒绝v5库；回滚不能只切旧代码，必须停服务并配套恢复升级前数据库备份（回滚后的数据库不含升级后新写入的数据）。没有新增Python或模型安装步骤。

部署完整交付HEAD，不单独部署前面的基础/写投影提交。首次大历史库可能需要一次目标证据重算与统计回填；暖态请求和后续启动不代表首次迁移耗时。本轮没有按实体拆表、修改OCR/ASR模型或更改其他界面样式。后续只按真实使用反馈决定是否压缩首次指纹失效时的语言证据回填成本；不将其列为已解决。

## 补充：真实启动器的冷升级竞态

首次候选提交a33d0c4的隔离全量已146/146通过（7.9分钟，`first-full-a33d0c4.json`），随后对40k v4副本运行正式 `scripts/start.mjs`，发现单进程迁移验收未覆盖的启动阻断：server/worker并发打开库，192MiB堆限制的worker先拿到升级并在全量装配阶段OOM，启动器因子进程退出停止整组。原日志 `startup-race-before.log` 保留。这不是通过调大heap或busy_timeout解决的。

修复：server完成数据库初始化和listen后通过IPC发ready；启动器收到有效ready才启动worker。重复消息、失败、SIGINT/SIGTERM均有回归；手动单起server、没有IPC时仍正常工作。worker原内存预算保持不变。

真实冷启动复验 `startup-order-after.json`：使用修复提交924a0df的隔离编译，40k v4副本的server在69.516秒就绪，worker在70.282秒就绪，统计派生40,000行、schema5、HTTP统计与原响应相同，自动备份1份；启动器收到SIGTERM后退出0，4405释放。该数值是整套启动（含模块导入、迁移、回填），与前述createRuntime计时分开。首次验证脚本误把 `/proc/<pid>/task/<pid>/children` 必须列出两个子进程当作前提，读到0而断言失败；当时实际两进程已就绪。保留该探针日志，改用就绪日志、启动器生命周期及退出/端口释放验证后重新冷启动通过，没有改生产代码来绕过断言。

新增启动器测试7项，最终根单测173文件、1059通过/2跳过。包含启动修复的新最终提交须重新完整构建/Playwright，不能拿a33d0c4的绿色结果交付；新的准确HEAD以 `final-validation.json` 为准。部署使用新版 `pnpm start` / `node scripts/start.mjs`，让server完成升级后再启受限worker。
