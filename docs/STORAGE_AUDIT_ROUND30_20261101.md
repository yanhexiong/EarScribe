# 第 30 轮存储事实审计（2026-11-01）

## 范围与复现口径

- 源码基线：`86f0008bfa4c2a6434eb7d87955d354420ce7c96`。本轮只提交文档，无产品代码、schema、索引或缓存改动；`packages/storage/src/schema.ts:5` 的 `CURRENT_SCHEMA_VERSION` 仍为 3。
- 小样本是 `~/claude-scratch/ltt-test/listening.sqlite` 的只读 `DatabaseSync` + `VACUUM INTO` 副本，目标为 `~/claude-scratch/round30/real/listening.sqlite`。这是常驻测试项目，不是用户真实数据。没有读取 secrets，也没有复制媒体或启动服务。4402、前端 worktree、根目录 dist 均未动。
- 大样本来自 `scripts/fixtures/round22-history-generator.ts`：200 材料 × 150 句，10k 作答、3k 学习项/错误、1k 复习，词形组和句子上下文互不相同；另测 20k / 40k 作答。部分材料故意留在未发布阶段，所以有 191 个练习版本、28,650 个 blanks，而非每份材料都有已发布练习。
- Node v24.20.0，Linux x86_64，AMD EPYC 7663，224 逻辑核，共享宿主。各计时任务串行执行以减少本轮相互干扰，但没有清空 OS 页缓存或隔离宿主的其他负载。冷首指新进程/新数据库副本/首次业务请求，不等于物理磁盘冷读。
- HTTP 测量用 `buildServer().inject()`，无网络传输。读取每项 3 次计数关闭控制 + 1 次插桩；冷提交为 5 次无插桩控制 + 5 次插桩。SQL 返回行数不是扫描行数；JSON.parse 次数包括重复解析、HTTP/DTO 边界，不等于不同实体数。各阶段独立中位数不能相加当作中位总耗时。
- 脚本、原始 JSON 和 SQL shape 保留在 `~/claude-scratch/round30/`；未提交数据库、学习内容、SQL 参数或 fixture 大对象。表中 JSON 字节为 UTF-8 字节，不含索引页及 SQLite 行开销，平均值取整。

## 1. 实体、关系列与元数据

### 1.1 全部 22 种 entity

`packages/contracts/src/index.ts:384` 定义领域数组，`packages/contracts/src/library.ts:107` 定义三个 library 数组。`packages/storage/src/state-codec.ts:220` 从实体字段及父图派生关系列，`:354` 序列化实体。关系列和 JSON 内 ID 是重复表示；`state_rows` 没有实体间外键约束。

下表每个字节单元为「平均 / 最大」，关系为两份数据非 NULL 列的并集（空集合写 —）。别名：M=material_id，R=revision_id，E=exercise_id，V=exercise_version_id，S=segment_id，H=session_id，A=attempt_id，L=learning_item_id，O=observation_id，Q=review_attempt_id，C=card_id，U=learner_id，B=shelf_id，P=parent_id。

| entity / 内容                                  | 小样本行数 | 大样本行数 | 小样本 JSON bytes | 大样本 JSON bytes | 非空关系列             |
| ---------------------------------------------- | ---------: | ---------: | ----------------: | ----------------: | ---------------------- |
| `attemptCorrections` 提交后的订正              |          1 |          0 |         289 / 289 |             0 / 0 | M, E, V, H, A, U       |
| `attempts` 已提交作答和 outcomes               |          1 |     10,000 |         864 / 864 |         446 / 447 | M, R, E, V, S, H, U    |
| `blanks` 挖空定义                              |        222 |     28,650 |         328 / 337 |         233 / 233 | M, R, E, V, S, U       |
| `errorAnalyses` 错误归纳版本                   |          2 |      3,000 |         420 / 436 |         427 / 428 | M, E, V, L, O, U       |
| `errorObservations` 错误观察及证据快照         |          1 |      3,000 |         914 / 914 |         629 / 630 | M, R, E, V, S, A, L, U |
| `exerciseVersions` 发布版本及句子/空项 ID 列表 |          3 |        191 |     5584 / 15,441 |      5412 / 5,412 | M, R, E, U             |
| `exercises` 练习                               |          3 |        191 |         192 / 192 |         126 / 126 | M, U                   |
| `idempotencyReceipts` 提交幂等回执             |          5 |     12,000 |         561 / 770 |         329 / 334 | U                      |
| `learners` 学习者                              |          1 |          1 |           80 / 80 |           80 / 80 | —                      |
| `learningItems` 学习项及句子上下文             |          1 |      3,000 |         558 / 558 |         373 / 374 | M, R, E, V, S, U       |
| `library.entries` 书架材料项                   |          3 |        191 |         387 / 456 |         230 / 231 | M, R, E, V, U, B       |
| `library.plans` 每日计划                       |          1 |          0 |      1387 / 1,387 |             0 / 0 | U                      |
| `library.shelves` 书架                         |          1 |          1 |         225 / 225 |         256 / 256 | U                      |
| `materialRevisions` 修订及整份 correctedText   |          7 |        200 |    26678 / 66,239 |    17096 / 17,097 | M, P                   |
| `materials` 材料元数据                         |          4 |        200 |         596 / 679 |         441 / 441 | U                      |
| `reviewAttempts` 复习作答                      |          1 |      1,000 |         324 / 324 |         239 / 239 | C, U                   |
| `reviewCards` 复习调度卡                       |          1 |      3,000 |         634 / 634 |         542 / 568 | L, U                   |
| `reviewEvents` 评分/调度事件快照               |          1 |      1,000 |         972 / 972 |         787 / 787 | Q, C, U                |
| `segments` 句子与时间边界                      |        619 |     30,000 |         624 / 963 |         309 / 310 | M, R                   |
| `sessionDrafts` 未提交草稿                     |          2 |         10 |         250 / 272 |         186 / 187 | M, E, V, H, U          |
| `sessions` 听写会话                            |          2 |         76 |         298 / 309 |         213 / 213 | M, E, V, U             |
| `translations` 句子译文                        |        608 |     30,000 |         287 / 528 |         183 / 184 | M, R, S                |

合计：小样本 1,490 行，大样本 125,711 行。冷提交 seed 保留9个额外的预留空会话；回填脚本按已有attempt裁掉这些会话，因此其10k为125,702行，两者不是漏数。14 个关系字段外还有 `ordinal` 和 `position`；`ordinal` 是句子顺序，`position` 用于保留数组顺序，不能当作第 15 个 ID 关系。小样本14列共20,860格，其中16,349为NULL（78.4%）；大样本1,759,954格，其中1,282,007为NULL（72.8%）。每列非NULL数量保留于inventory JSON。`state-codec.ts:220-321` 的关系来源还包括parentRevisionId→parent_id及父图继承，不只取实体自身的同名字段；表中只报告实际非空使用，不将某个空集合当作不支持该关系。

SQLite dbstat：小样本state_rows表页1,298,432 bytes、其29个索引876,544 bytes；大样本分别56,885,248与49,508,352 bytes。这是包含页空隙的占用，不是全部JSON净载荷；未实施独立表对照，不能据此算出换表能省多少。

当前不是“12 个索引”：`schema.ts:36` 的 12 个基础索引，加 `query-indexes.ts:3-52` 的 16 个命名查询索引，再加 `(entity,id)` 主键，共 29 个 state_rows 索引。主键选 ID，基础索引选 material/revision/version/session 等关系；其余包括 learner+时间、dueAt、contextKey、最新归纳、幂等 receipt 的表达式/partial 索引。两份数据库索引总数均为 45（含其他表和自动索引）。

### 1.2 state_meta 实际内容

| 内容          | 小样本 bytes | 大样本 bytes | 实际字段                                                                                                                       |
| ------------- | -----------: | -----------: | ------------------------------------------------------------------------------------------------------------------------------ |
| `json`        |          182 |          153 | `schemaVersion:1`、`stateVersion`、`library.settings.local`；local 含版本、每日分钟数、书架 ID 数组，小样本另有 includeReviews |
| `arrays_json` |          341 |          341 | 22 个数组名称的目录，不含任何实体正文、数组内容或历史记录                                                                      |

`arrays_json` 的 22 个名字就是上表 entity。`schemaVersion:1` 是逻辑状态/备份格式版本，不是 SQLite 的 `user_version=3`。

读者：`state-scope.ts:25`、`query-scopes.ts:18`、`state-repository.ts:165`；恢复者：`state-selection.ts:88`、`state-codec.ts:397`。写者：`state-codec.ts:354-394` 的 encodeState 和 `state-repository.ts:99-142,145-156` 的 save/replace。每次 scoped 写入重新序列化这两个小字符串；`application-context.ts:202-207` 增加 stateVersion，通常触发一条 `UPDATE state_meta SET json=?,arrays_json=? WHERE id=1`。**即使数组目录未变，该 SQL 仍赋值两个字段**，不是只更新 json；没有重写整个库的 JSON。

### 1.3 runtime records 与历史投影

| records collection          | 小样本行数 | 平均 / 最大 JSON bytes |
| --------------------------- | ---------: | ---------------------: |
| `alignments`                |          3 |       323629 / 501,458 |
| `audioRegions`              |          2 |              328 / 395 |
| `backups`                   |          2 |              232 / 232 |
| `documents`                 |          3 |           4299 / 4,492 |
| `exports`                   |          3 |       121463 / 181,143 |
| `importAssets`              |          4 |              331 / 332 |
| `jobs`                      |         21 |          2250 / 11,735 |
| `localImports`              |          2 |              165 / 165 |
| `materialProcessingOptions` |          4 |              142 / 142 |
| `media`                     |          4 |              304 / 307 |
| `originalDocuments`         |          3 |              123 / 124 |
| `processingReports`         |          1 |              518 / 518 |
| `sourceEvidence`            |          4 |              554 / 948 |
| `videoSources`              |          3 |              236 / 250 |

`records` 共 59 行：runtime 的任务、媒体/文档描述、对齐结果、导出等；`schema.ts:60-75`。`record-codec.ts:36-69` 把任务 checkpoints/output/history 拆到 `record_payloads`，保留任务元信息、input 和事件等。小样本 payload 共 908 行：869 checkpoint（7,033,029 bytes）、21 history（23,405 bytes）、18 output（39,890 bytes）。完整任务 get 会 hydrate；列表读 `record-repository.ts:293-309` 的 metadata/summary，不解析这些大 payload。非任务集合（例如 alignments）仍整条 JSON。

`history_meta/history_targets/history_successes` 是可重建的学习证据投影（`history-schema.ts:15-59`），并非任务的 history payload。小样本 targets/successes=2/2，大样本=8,000/16,000。原始正确 outcomes、reviewAttempts、blank/segment/item/card 仍在 state_rows，history 表重复保存语言键、上下文和成功时间/来源等派生字段；不重复整个 attempt JSON。另有 revision.correctedText 与 segment.text、版本的 ID 数组与关系行、错误上下文/复习事件快照等业务冗余。是否改变这些表示方式属于另一个设计决定。

列表会解析全部任务 metadata，未做数量分页；大 payload 拆分并不等于任务数无限增长时列表成本恒定。读测量用同一领域 seed 加原 fixture 的 22 条 runtime records（21 jobs + 1 media）；冷提交/回填 seed 故意只装领域 state，不装这 22 条 records。两种口径分开，不用空任务列表证明任务轮询性能。

## 2. 三条写路径：实际 API → SQL

### 2.1 提交一句听写

调用链：`apps/server/src/server.ts:620` → `packages/domain/src/application.ts:241` → `dictation-submission.ts:27-66` → `SqliteStore.runProjected`（`packages/storage/src/index.ts:140-153`）→ sessionSubmission 查询（`query-scope-operations.ts:65-73,246-283` / `query-scope-state.ts:125-142`）→ 领域作答 → `state-repository.ts:99-142` diff → `packages/runtime/src/history-index/index.ts:34-80` 增量投影 → 响应投影。

读范围含当前 session 已提交的 attempts/corrections 和当前练习版本的 blank contextKey 对应学习项，不是全账户历史。`application.ts:353-357,444-450` 的完成句扫描仍随本 session 作答数增长。SQL 先找 receipt/session，再按 ID / session_id / contextKey 表达式索引读取，diff 只写变化行。

在小样本的新会话中，提交一条含两个 blank 的句子（均答错），HTTP 200，单次插桩 69.05 ms：

- 8 条新 state_rows INSERT：attempt ×1、observation ×2、analysis ×2、receipt ×1、learningItem ×1、reviewCard ×1；session/draft 各 1 upsert；state_meta 1 update。不是固定“每次 8 行”：学习项复用、答案正确与否均影响行数。
- `history_successes` 按本 attempt 执行 DELETE，实际改变 0 行；没有正确 outcome，所以成功证据 INSERT 仅 prepare，未执行。
- SQL shape 包括元数据读取、receipt 唯一键查询、ID/关系范围 SELECT、MAX(position)（6 类新实体各一次）、上述 INSERT/upsert/UPDATE、历史来源/分组 CTE。写入 state_rows 的 JSON 参数共 5,883 bytes；全请求 JSON.stringify 79 次 / 22,070 bytes（包括请求/响应边界，不是存储独占）。

### 2.2 保存一句校对 / 确认一句

两条链的 API 相同：当前句操作（`apps/web/src/pages/material-workflow-actions.ts:220-237`，只读）→ 整份修订 payload（`material-revision-persistence.ts:169-245`，只读）→ `PATCH /revisions/:id`（`apps/server/src/server.ts:375`）→ `MaterialAuthoring.updateRevision`（`packages/domain/src/material-authoring.ts:128-168`）→ `makeRevisionSegments`（`revision-segments.ts:5-40`）→ revision scoped diff。

选用副本中一个未发布的 258 句修订。先等长替换一句的一个字符保存，再把一句 alignmentStatus 设为 manual 确认；都是 HTTP 200：

| 操作     | 单次插桩耗时 | 实际 SQL 改行                                                                                             | state_rows 写入 JSON bytes | 全请求 stringify 次数 / bytes |
| -------- | -----------: | --------------------------------------------------------------------------------------------------------- | -------------------------: | ----------------------------: |
| 保存一句 |     76.39 ms | segments 258 DELETE + 258 INSERT；translations 同样 258+258；material/revision 各 1 upsert；meta 1 UPDATE |                    253,338 |               1,582 / 573,379 |
| 确认一句 |     43.25 ms | 同上                                                                                                      |                    253,332 |               1,568 / 573,154 |

每次重新分配全部 segment/translation IDs，**净行数不变，但实际执行 1,032 次 delete/insert，再加 2 upsert 和 1 metadata UPDATE**。SQL 先按 revision_id 取 258 segments+258 translations，diff 比较后按主键逐条删除/插入。整份 correctedText（本修订 JSON 66,239 bytes）也重新序列化；没有全库序列化。保存句子后 translation 总字节减少 1,032，来自修改句的译文继承/待补表示变化，不是行数减少。该过程与是否把 segments 放到独立表是两个因素。

两次 stateVersion 都 +1；meta 字符串长度不变不等于没有写入。完整 SQL shape、调用次数、返回行和 changes 在 `round30/paths/trace.md` / `trace.json`。`BEGIN/COMMIT` 属于事务边界，明细表统计 prepare/run/all/get；不能把 SQLite changes 当作净新增行数。以上三个耗时仅单次路径核对，不当作稳定基准。

独立的单句译文保存则走 `PUT /revisions/:id/translations/:segmentId`（`authoring-routes.ts:81-102` → `packages/domain/src/translations.ts:9-49`），修改一条 translation；它与当前句确认的整份修订保存不是同一个接口。

## 3. 重读清单、查询计划和调用频率

下表按本轮 12 个交互 GET 样本的控制耗时排序列前 10；不是对所有参数组合、后台归档或所有历史规模的全局上界。每项均 HTTP 200，3 次控制中位数；SQL/parse 是另一次插桩统计。JSON.parse 次数含同一行在恢复、校验、业务读取中的重复解析，SQL 行是所有 SELECT 返回行累加。材料目录很多 parse 是小的投影字段，不能单看次数判断成本。

| 路径                      |  控制 ms | 插桩 SQL ms / 返回行 | parse 次数 / MiB | 频率、选择与后续处理（路径省略公共前缀）                                                                                                            |
| ------------------------- | -------: | -------------------: | ---------------: | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/stats`                  | 18510.68 |      141.37 / 39,269 |   88,538 / 35.20 | 总览/统计加载；learner 索引筛 attempts；JS 展开 outcomes、逐条 find blank/segment、语言分析；statistics.ts:12-117 / query-scope-statistics.ts:8-117 |
| `/error-groups`           | 14751.62 |      253.05 / 59,457 |  116,726 / 45.35 | 错词归纳页加载/筛选；完整历史图后 JS aggregateErrorHistory；application.ts:725-739 / query-scope-history.ts:16-91                                   |
| `/errors`                 |  3872.69 |      436.26 / 65,458 |  125,726 / 49.28 | 错词页加载/筛选/翻页；SQL 无 LIMIT，domain 排序分页；每个返回 observation 再 aggregateErrorHistory；application.ts:645-722                          |
| `/materials`              |   171.51 |      120.36 / 30,782 |    30,391 / 0.23 | 材料目录加载/搜索；全 materials，批取当前 revisions/segments；JS 搜索/排序聚合；material-catalog.ts:17-93（storage）/ :8-85（domain）               |
| `/reviews/due?limit=20`   |    43.57 |           3.84 / 799 |     1,469 / 0.56 | 复习页加载/刷新；SQL learner+dueAt+LIMIT，补读20张卡的上下文；query-scope-history.ts:261-313                                                        |
| `/library/materials`      |    25.55 |           6.65 / 775 |     1,550 / 8.41 | 书架材料列表加载；全 learner 材料/书架 entry 与发布版本元数据；query-scope-library.ts / library-application.ts                                      |
| `/exercises/version_000`  |    11.74 |         4.32 / 1,363 |     2,125 / 0.65 | 练习页打开/刷新；ID 和 revision/version 关系索引，当前版本图；query-scope-operations.ts:37-52 / query-scope-state.ts:65-103                         |
| `/sessions`               |    10.27 |           2.82 / 449 |       688 / 0.91 | 会话列表加载/翻页；learner/status/cursor 条件；不传limit时不限制；SQL按session_id汇总attempt数；application-queries.ts:46-73                        |
| `/materials/material_000` |    10.12 |         3.54 / 1,061 |     1,519 / 0.43 | 材料打开/切换；material_id 聚合，含该材料全部修订；state-scope.ts:57-87                                                                             |
| `/sessions/session_066`   |     7.89 |           2.63 / 712 |     1,121 / 0.37 | 会话继续/刷新；session_id 聚合及版本图；query-scope-state.ts:125-142                                                                                |

另外：`GET /jobs` 21 个 job、294 个拆分 payload 的控制中位 **1.27 ms**，插桩 SQL 0.29 ms / 返回 63 行，parse 84 次 / 14,049 bytes。列表没读取 4,348,953 bytes payload 正文。`GET /daily-plan/today` **0.61 ms**；fixture 没有当天计划，仅返回小的空态，**不代表有大量计划任务时的耗时**。小样本另有一份实际 plan，已在实体表记录，未把空态数字外推。

EXPLAIN QUERY PLAN 在插桩请求之外，用相同绑定参数执行，原始计划在 `round30/reads.json`。实选索引包括：

- 材料详情：`state_rows_material` / 主键；练习：`state_rows_revision`、`state_rows_exercise_version` / 主键；材料目录：`state_rows_append_position`、`state_rows_revision` / 主键。
- 复习到期：`state_rows_review_due`；会话计数：covering `state_rows_session`，会话选择本轮实际选 `state_rows_learner`，不能只根据“有某索引”声称一定用了它。
- 错词/归纳：learner、observation、learning_item、attempt、review_attempt_learner_observed 等索引，另有 json_each 虚拟表与临时排序 B-tree。统计也用 learner、review_due、analysis_latest 等索引。**有索引仍可能读取一位学习者的大部分历史；不等于有 SQL 分页。**
- 任务：`records_collection_created` 与 payload 主键，伴随临时排序；没有 full payload JSON 装配。

### 3.1 索引历史适配器的覆盖边界

`packages/runtime/src/history-index/groups.ts:19-97,120-164` 的 CTE membership + history_successes 索引查询用于听写提交响应等，**`GET /error-groups` 并未调用它**。后者仍走 `application.ts:725` → `aggregateErrorHistory`（`error-history.ts:32-119`）→ `history` scope，选择成功候选 attempts/上下文再做 JS 语言归纳。`GET /errors` 在分页后，对每个返回 observation 调用该聚合（`application.ts:698`）；默认页100条。与 SQL 无 LIMIT 的源加载叠加，形成重复计算。

`GET /stats` 在 `statistics.ts:66-71` 对每个 outcome 用数组 find 找 blank 和 segment，再调用 classifyExpectedOpportunity。实测 SQL仅141.37 ms、parse175.81 ms，而总控制18.51秒；差值含领域计算、校验、clone和序列化，本轮没有把这项差值进一步归因成单一函数，不能称为纯数据库时间。

完整快照/备份属于显式冷路径：`state-repository.ts:54-63` 用窄列 `SELECT entity,id,position,json FROM state_rows NOT INDEXED`，`state-codec.ts` 还原；`index.ts:191-206` 归档非排除 records，`backup.ts:143` 之后还涉及媒体读取、校验和压缩。本轮没有重测其总耗时，不能把交互GET排名当成备份性能排名。worker 按材料/修订 scoped 读取时，数据量随该材料的修订/句子累计，未因任务后台执行而自动变成常数。

## 4. 最坏冷首提交：5 次拆解

使用同一个 worst 10k seed，每次只读 VACUUM INTO 新副本，独立进程启动 runtime 后发第一次提交；五次选不同预留 session，但请求形状与答案相同。复制、模块加载不计入 HTTP。5次控制均200，耗时分别 **271.54 / 281.98 / 253.20 / 274.33 / 264.92 ms**。控制中位/最大 **271.54 / 281.98 ms**；插桩中位/最大 **297.17 / 328.61 ms**，中位约增加9.4%。旧“255 ms”与本轮不是严格同轮A/B，不能写成性能回归百分比。

| 请求阶段（互斥区间）                           | 中位 ms | 最大 ms |
| ---------------------------------------------- | ------: | ------: |
| scoped load（读取+解码）                       |   14.35 |   19.86 |
| 领域作答计算                                   |   63.91 |   68.49 |
| encode/diff/save（含 SQL）                     |   10.35 |   12.27 |
| 历史证据写投影                                 |    2.09 |    2.14 |
| 响应历史分组投影                               |  155.55 |  185.42 |
| 其余：路由/校验、事务边界、clone、响应序列化等 |   52.46 |   53.95 |
| HTTP 总计（插桩）                              |  297.17 |  328.61 |

嵌套观测：每次31次新 prepare，中位/最大5.32/6.01 ms；51次 statement 调用，中位/最大103.80/130.51 ms（含12次WITH），包含在上表各阶段内，**不能另加**。实际改变9行（8 INSERT +1 meta UPDATE）；响应约1,934,105 bytes，包含完整返回分组。它不是一次修改写入几MB状态，响应组装是主要区间。

`readonlyOpenMs` 0.09 ms 是 runtime 初始化后额外打开只读连接的探针，**不是实际启动开库耗时**。原5次 createRuntime 初始化总中位107.58 ms / 最大130.07 ms，包含 SqliteStore 构造、schema校验、ensureQueryIndexes、初始元数据和 runtime 其他设置；另列的初始化拆解见下表，不把初始化与HTTP相加冒充每次提交耗时。

追加5个独立进程，只构造SqliteStore、不提交请求；在scratch复制的storage入口加计时，其他源码与原模块一致。用于细分真实构造边界：

| 初始化阶段                                           | 中位 ms | 最大 ms |
| ---------------------------------------------------- | ------: | ------: |
| SqliteStore构造总计                                  |    4.47 |   18.89 |
| initializeStorage（已有v3校验，无迁移）              |    1.14 |    1.16 |
| ensureQueryIndexes                                   |   0.119 |   0.124 |
| history.initialize（已回填状态）                     |   0.095 |   0.098 |
| 构造剩余：含实际开库、PRAGMA、事务、repository设置等 |    3.13 |   17.62 |
| 嵌套prepare：12次，不另加                            |   0.433 |   0.442 |

无法独立截取new DatabaseSync构造，所以**实际开库耗时包含在构造剩余中，没有孤立毫秒值**。这里的SqliteStore构造不含createRuntime其余初始化，两个表不混用。五次schema均3，history无重建；不代表待回填库启动也只需几ms。

## 5. 10k / 20k / 40k 历史回填：分段与规模

40k fixture 由现有生成器生成；20k从40k删除尾部20k prefill成功作答及对应receipt/session，10k亦只保留原10k。保留相同的200材料/30k句、3k学习项/错误和1k复习。每档新数据库，先 `replaceData(... records:[])` 写入源状态（store未装history adapter），再单独事务 `history.rebuild(db)`。生产运行时装有 adapter，恢复备份的 `replaceData` 会在同一事务重建；本实验拆开是为了计时，不是产品把二者分开提交。

| 作答量 | state_rows | 源状态装入（控制） | 回填（控制） | target / success 行数 |
| -----: | ---------: | -----------------: | -----------: | --------------------: |
| 10,000 |    125,702 |            3.362 s |     15.447 s |        8,000 / 16,000 |
| 20,000 |    145,769 |            3.855 s |     19.856 s |       10,000 / 36,000 |
| 40,000 |    185,902 |            6.530 s |     54.912 s |       28,650 / 76,000 |

每档1次无插桩控制+1次诊断，不包含重复方差测量。40k本轮54.912秒，没有复现早期75秒原值；不是同轮旧新二进制A/B，不把差异宣称为本轮优化收益。

诊断阶段表，单位 ms；prepare 与执行分开；SQL写均为history表写，不能再另加“历史投影”一列。Other SQL含事务和未归类语句；Other JS为扣除已计区间后的残余。

| 作答量 | prepare |  SQL读 |    SQL写 | 其他SQL | JSON parse | stringify |  语言分析 | 其他JS |      总计 |
| -----: | ------: | -----: | -------: | ------: | ---------: | --------: | --------: | -----: | --------: |
|    10k |  152.77 | 167.64 |   265.95 |  115.27 |      80.64 |     23.44 | 14,389.34 | 277.59 | 15,472.65 |
|    20k |  194.80 | 316.80 |   535.53 |  259.41 |     126.28 |     29.16 | 18,132.69 | 415.48 | 20,010.16 |
|    40k |  524.19 | 897.64 | 1,199.90 |  711.92 |     305.70 |     83.37 | 50,662.93 | 864.69 | 55,250.34 |

对应 prepare 次数8,102 / 10,178 / 29,056，语言分析次数8,000 / 10,000 / 28,650。`history-index/index.ts:93-105` 依次找成功来源、找正确blank、投影target、写target、刷新success；`source-references.ts:9-24` 在SQL用json_each展开outcomes；`targets.ts:37-55,152-228` 读blank/segment JSON并计算语言键和机会类型；`:237-259` 有批内memoizer，但最坏fixture每个上下文不同，不能复用。

语言分析占诊断墙钟约90.6%–93.0%，每个target约1.77–1.81 ms。SQL写从0.266秒到1.200秒，JSON parse从0.081到0.306秒。`targets.ts:79-102` 每个target重复prepare确实存在，40k的28,650次target prepare占总prepare绝大部分；但全部prepare仅0.524秒，不能解释50秒级语言分析。本轮没有修复它，也没有把“可能省下的prepare总时”当作已验证收益。

**规模关系的可确认范围**：作答2倍时回填1.29倍，再2倍时2.77倍；4倍作答合计3.55倍回填。但不同点覆盖的target数量也从8k→10k→28.65k，不能据这三点证明“对attempts线性/超线性”。已测语言分析时间与target数量基本同比；success写入量16k→36k→76k随新增成功来源增长。SQL/JSON/其他JS也受target与success覆盖影响，不只受attempt行数影响。

### 5.1 源状态装入，不等于一次普通导入

插桩源装入包含批量删除/插入与28个命名state_rows索引暂时移除/重建（`bulk-state-write.ts:8-23`），不是schema迁移；此段不含上面的history回填。

| 作答量 | 插桩总计 ms | prepare ms | SQL执行 ms（含索引DDL） | stringify ms | 其他JS ms |
| -----: | ----------: | ---------: | ----------------------: | -----------: | --------: |
|    10k |     4110.82 |       0.42 |                 3282.50 |       146.04 |    681.86 |
|    20k |     4635.38 |       0.40 |                 3556.93 |       193.38 |    884.68 |
|    40k |     7254.93 |       0.31 |                 5937.21 |       234.44 |   1082.97 |

源装入插桩比控制多约0.7–0.8秒，因它逐次拦截十几万次语句；控制值更适合比较墙钟，拆解仅用于定位。这里是fixture/恢复用的全量replaceData路径；普通材料导入只写材料聚合。`packages/runtime/src/backup.ts:527` 的恢复确实调用replaceData，因此重建成本并非用户永远遇不到的“纯fixture成本”：旧数据首次投影初始化、需要rebuild的状态、恢复学习备份都可能触发。压缩包解压、媒体复制、校验不在这些数字内，未把它们叫作完整恢复耗时。

## 6. 选项与代价（未实施的部分均无性能实测）

### 6.1 改动面和兼容边界

搜索生产源码中 `state_rows|state_meta` 得 **25个直接SQL/结构相关模块：storage18、runtime7**（列表在 `round30/sql-surface.txt`）。这是需要核对的依赖面，不是承诺实际只改25文件；测试、contracts、备份适配器另计。runtime7为application-queries、revision-catalog、history-index的groups/index/targets/source-readers/source-references。前10读的查询都集中在storage的query-scope-*、catalog和domain的聚合逻辑，表结构与领域计算是分开的成本。

| 选项                                                    | 改动范围 / 文件数口径                                                                                                                                                                | 迁移及可逆性                                                                                                | 两个冷路径及重读的影响                                                                                                                                                                                                       | 风险边界                                                                                                                     |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| 保持通用表，只补索引或缓存                              | 单个索引的DDL可局限1个索引模块，查询适配另计；缓存增加失效/重建/测试文件，未实现所以无确定文件数                                                                                     | 普通索引可DROP回退；持久缓存要区分可丢弃派生表与主状态。不是所有缓存都无需迁移                              | **实测约束**：回填prepare+SQL远少于语言分析；冷提交主要是响应历史投影。**推测**：索引只能减选取/排序成本；缓存能否减少分析依赖命中与失效策略，未测。材料/会话/练习已走关系索引，不能假定还缺一个索引便解决最慢三项           | 表/JSON/旧备份表示可保持；缓存过期、跨进程失效、恢复后重建是新增正确性负担                                                   |
| attempt / learning_item / card 等高频实体独立，其余保持 | 至少涉及schema、迁移、state-codec/repository/selection、history和statistics/operation查询、runtime直接SQL。25模块是全局核对面，热实体准确编辑数要由具体列/兼容策略决定，本轮未写原型 | 需跨表原子迁移和数量/内容校验；未实现反向迁移，不能称“可逆”。老二进制直接读新库不成立；旧格式备份导入需适配 | **推测**：typed列能减这些实体的JSON抽取/重复解析；错词、统计、归纳仍包含segments/blanks和语言计算，单纯换表不消除它们。冷提交响应组装和40k语言分析不会因换表自动消失。详情、目录、书架主要实体若不拆，直接影响有限；无测量值 | 通用表与新表两套读写范围、ID关系/顺序保持、投影source joins、旧备份还原和删除级联需一致                                      |
| 全部22种实体独立表                                      | 上述25模块均需逐个核对，再加逻辑备份/恢复、契约codec和回归测试。实际文件数未确定；不能从“22种”推断“22个文件”                                                                         | 主状态全迁移，需完整备份/事务/内容校验；本轮无正向或反向迁移，回退只能描述为未验证                          | **推测**：各实体可用专用列、约束、查询投影；最慢三读中SQL和parse已量到只占一部分，领域算法不变时其余成本仍在。保存一句的全修订ID重建也不是换表自然解决。可能减少通用列/索引开销，但没有独立表原型，无法给毫秒收益            | 22种实体、修订快照、事件/证据冗余、数组顺序、备份schemaVersion1与SQL版本的转换、history重建都需覆盖；删除/导出不能遗漏某一表 |

对前10重读逐项的影响范围（以下都是**推测，未做表结构原型**）：

| 读路径          | 仅索引/缓存                                        | 热实体独立                                             | 全实体独立                                       |
| --------------- | -------------------------------------------------- | ------------------------------------------------------ | ------------------------------------------------ |
| stats           | 可改变选择或缓存统计；逐outcome find/分析另算      | attempt/card读取和字段投影可变；blank/segment查找仍在  | 可改全join/投影；语言计算仍需处理                |
| error-groups    | 可复用现有history投影，但这本身是查询/语义整合工作 | item/attempt部分可变，observation/analysis若不拆仍JSON | 可改所有来源读取；聚合算法不会自动改变           |
| errors          | 索引不自动加SQL分页，也不去掉每条relatedGroups聚合 | 同上，只覆盖部分实体                                   | 同上，分页和聚合仍是独立改动                     |
| materials       | 可缓存摘要/筛选；已用索引                          | 这些热实体不是目录主体，直接作用有限                   | 可投影材料/句子/版本摘要                         |
| reviews         | 到期索引已有，可缓存提示上下文                     | card/item选择可变                                      | 连同segment/version上下文可投影                  |
| library         | 可缓存材料/发布摘要                                | 主体仍是材料/entry/version                             | 可减少版本/修订大JSON装配                        |
| exercise        | 当前版本图已按ID/关系选择                          | 大部分图仍是其他实体                                   | 可改图的窄投影；仍需返回句子/空项                |
| sessions        | session筛选和attempt SQL计数已有                   | attempt计数/连接可变                                   | session/版本/attempt都可投影                     |
| material detail | 限定修订/字段需另改读模型                          | 材料/修订/segment不是热拆目标                          | 可改明细投影；全部历史修订的选择范围不会自动缩小 |
| session detail  | 缓存/选择范围可调                                  | attempt/item载荷可变                                   | 全版本图都可变；返回内容决定最低成本             |

备份目前的逻辑格式是schemaVersion1；`index.ts:191-218`、`backup.ts:143,527` 将逻辑快照与SQL表示隔开，`packages/runtime/src/legacy-backup-restore.test.ts` 和 `packages/storage/src/migration.test.ts` 有旧格式覆盖。任何换表方案都必须维持这条输入/输出边界，并在新布局上重建history；现有测试通过不等于尚未实施的新迁移已经安全。

## 7. 可复核产物与验证

| 产物（均在 `~/claude-scratch/round30/`）                                                                                | 用途                                                            |
| ----------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `scripts/inventory.py`；`real-inventory.json`；`synthetic-full-inventory.json`                                          | 只读盘点、UTF-8字节、每关系列非NULL计数、索引DDL、dbstat        |
| `paths/trace.mjs`、`trace.json`、`trace.md`                                                                             | 三条真实API写请求的SQL shape、changes、序列化计数；不记录绑定值 |
| `scripts/reads.mts`、`reads.json`、`reads.log`                                                                          | 12条GET、3控制+1插桩、每个SQL的EXPLAIN计划                      |
| `cold/seed/worst-10k.json`、`cold/seed-data/listening.sqlite`                                                           | 冷首规范fixture/已建投影的seed；数据库只读复制                  |
| `cold/cold-submit-results.json`、`cold/init-profile-results.json`、`cold/cold-submit-profile.md`                        | 5控制+5诊断首请求、5次独立初始化、边界解释                      |
| `backfill/profile-history.mjs`、`control-{10k,20k,40k}.json`、`profile-{10k,20k,40k}-instrumented.json`、`summary.json` | 三档回填控制/阶段剖析                                           |

复现入口（从仓库根目录，先source nvm；有固定输出名的脚本重跑前须改为**新的scratch目标目录**，不要覆盖本轮产物）：

```sh
source ~/.nvm/nvm.sh
pnpm exec tsx <SCRATCH_DIR>/round30/cold/run-measurements.mts
pnpm exec tsx <SCRATCH_DIR>/round30/cold/run-init-profile.mts
pnpm exec tsx <SCRATCH_DIR>/round30/scripts/reads.mts
pnpm exec tsx <SCRATCH_DIR>/round30/backfill/profile-history.mjs \
  --fixture <SCRATCH_DIR>/round30/backfill/worst-40000.json \
  --size 20000 --mode instrumented \
  --db <SCRATCH_DIR>/round30/backfill/recheck-20k.sqlite \
  --output <SCRATCH_DIR>/round30/backfill/recheck-20k.json
```

原始读取脚本完成写出所有12条结果后，重复close了已由Fastify关闭的store，收尾退出1；只涉及scratch测量器，已删除多余close。所有36次控制/12次插桩HTTP均200，输出JSON已逐项核验；没有用这次收尾错误冒充产品异常或全量测试通过。文档中的读取控制是计数关闭（wrapper仍安装），冷提交/回填控制才是无插桩独立进程。

本轮没有发现经测量即可安全认定并修复的单点schema-free bug，因而没有产品代码修复、迁移或性能收益提交。重复prepare、全修订ID重建、错词/统计全历史计算均按现状记录，未扩大成实现任务。未跑单测/Python/build/Playwright：本轮只有文档变更，按约定只运行 `pnpm -s check`；具体结果见下方最终验证记录。

最终验证：`pnpm -s check` 退出0，日志为 `~/claude-scratch/round30/check.log`：

```text
Domain dependency boundary: OK
Full snapshot boundary: OK
Cross-package source import boundary: OK
Design token boundary: OK
```
