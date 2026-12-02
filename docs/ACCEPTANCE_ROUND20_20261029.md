# 第二十轮验收：底层架构审计与重构

执行日期：2026-10-30。起点提交：`692dd19`。本轮只做Web及其后端；真实模型调用为0，没有读取或复制个人`secrets.json`，没有向`~/.local/share/listening`写入。

## 当前结论

P1a–P1e的整合代码及规定全量检查已完成：check通过，单测716通过/2可选跳过，build成功，Playwright113通过。P1e修复追加测量发现的材料列表回退，迁移演练和同fixture前后性能测量已完成。尚未完成的是提交及原4402停机升级，受下述环境限制阻断；不能以副本通过替代原项目已升级。审计及后续分期见 [架构审计](ARCHITECTURE_AUDIT_ROUND20_20261029.md)。

当前环境有两个实际限制：仓库`.git`只读，显式stage本轮文档时返回`fatal: Unable to create '<USER_HOME>/listening/.git/index.lock': Read-only file system`，因此本轮没有新提交；4402旧实例属于宿主进程空间，工具发送信号返回ESRCH而端口仍在线，不能从当前工具停机。已向用户说明并请求在宿主终端停止旧实例，未擅自在旧进程运行时迁移原测试项目数据库。

## 主管与代理、审查修正

四名`luna_worker`先分别只读审计存储/领域、任务/worker、服务端/契约、前端；受工具并发上限限制，第四方向在有空位后启动。之后分配互不重叠的文件所有权，主管负责SqliteStore facade、StateRepository及其保护性测试、整合、真实副本/性能测量、文档和最终验证。必要的Web适配沿用用户第18–20轮授权，并记录在FE-40。

主管没有直接接收最初实现。复审中修正了：迁移备份文件描述符/失败回滚/实际备份文件核验；非任务records被错误强加id与任务字段；新ID不能覆盖未加载实体；scope外行不能因部分数组缺失被删除；跨材料历史引用必须补齐；任务摘要不能冒充完整output；对象可选undefined使用JSON省略语义；统一RouteRegistrar代替各路由复制签名；请求提交后的清理失败不能覆盖成功。前端最初复制多套详情加载effect，被要求抽成公共`useTaskDetail`并覆盖StrictMode、取消、迟到响应及重试。精确URL glob对新增摘要query不匹配的问题也经实际Playwright探针确认并修复；没有用未命中的mock冒充新行为验证。

代理曾在旧4402在线时提前运行根目录build，短暂造成新静态文件配旧后端；主管发现后从起点源码重建并恢复旧静态文件，也恢复匹配的旧后端构建输出。之后构建与浏览器全量验证在隔离源码镜像执行，避免再次改变旧实例页面。未把这一过渡情况当作产品故障隐瞒。

## P1a：持久层与迁移

- SQLite `user_version`升为2，移除`application_state`整库JSON。`state_meta`保留标量元信息和数组目录；`state_rows`按实体ID保存材料、修订、句子、空、会话、学习记录等，书架/entry/plan也拆行；关联ID和实体顺序有索引。不是每个字段一个SQL列，但一个句子有独立行，不再与全库共享一个JSON。
- `StateRepository`负责投影装配/差异写入，`RecordRepository`负责运行记录，codec负责纯编码，schema/迁移独立。SqliteStore只组合仓储、事务和归档边界。scope写入只比较实际加载的行；新增ID用INSERT拒绝覆盖未加载的同ID。
- 读快照使用DEFERRED事务，多查询保持同一版本；写使用BEGIN IMMEDIATE后再读取。保留WAL、foreign_keys、busy_timeout=5000，事务回调拒绝Promise。两个独立进程各修改20次计数，最终40，覆盖跨进程写者互斥。
- 迁移先取得SQLite BEGIN IMMEDIATE写锁，使用另一个只读连接，在私有`migration-backups/`内用VACUUM INTO生成0600一致备份；持有写锁期间没有schema或数据改动，备份仍为v1。独立打开生成的备份文件，比对版本及内容指纹后才开始迁移。server/worker并发启动由SQLite自身写锁串行化，等待者取得锁后重新检查版本；没有侧边进程锁文件。仅迁移期间将busy_timeout临时设为5分钟，结束后恢复5000ms。
- 所有schema和数据修改在一个事务内，逐集合计数及规范JSON内容哈希一致才删除旧表/更新版本/COMMIT。损坏JSON、重复ID、注入中途失败均回滚；保留自动备份。未来版本拒绝打开。测试另覆盖备份文件本身被篡改即拒绝迁移，以及两个独立进程由barrier控制的并发启动；不是仅靠重复跑过判断无竞争。
- 旧任务缺失的版本/运行次数字段只在迁移模块补齐；成功任务残留错误会归档到历史。运行时不保留旧schema分支。
- 学习ZIP的逻辑`schemaVersion: 1`维持稳定，与SQLite版本分离。新版本仍能恢复旧格式学习备份；`round20-legacy-backup-v1.json`由起点版本BackupService实际生成的合成小归档提取，带1材料/1句/1译文，非真实学习数据。恢复测试覆盖校验、apply、重开、导出内容一致及运行记录清除。

另外将第19轮实际保留的18,687,273字节旧ZIP（SHA256 `6975d0f940f71a410fbcfe7bf16308ccf1f51596c22a11ace6f91adb54327f13`）恢复到全新隔离目录`old-backup-restore/`：校验471.78ms，apply540.64ms，恢复后4材料/619句/222空/608译文及听写、订正、复习计数和状态哈希均与归档一致，24条学习records保持，4份媒体逐个SHA256一致。SQLite版本2、逻辑归档版本1，quick_check=ok；没有对4402执行恢复。原件`reports/old-real-backup-restore.json`。

## P1b：聚合读写与领域热点

新增显式`StateScope`：material/revision/session/exerciseVersion。材料详情、修订读取/编辑、会话读取/创建/草稿、听写提交等实际接入；提交所需学习历史及其跨材料父链也加载，但不会加载完全无关且未练习的材料。材料/会话投影抽成纯模块，以Map关联句子/空，保留domain端口边界。

全局`read()/run()`仍服务尚未迁移的列表、全局管理和备份流程，不能说“所有63处读取都已消失”。复习22/102次读取、其他全局查询、历史规模及联合命令继续在P2处理；材料目录已追加P1e专用查询。本轮性能fixture历史很少，不能证明大量错误历史下也有相同加速。

## P1c：任务物理拆分与传输边界

任务行保留窄metadata及索引列；checkpoint每键一行，output/history为独立payload。心跳和常规状态读取不再解析完整OCR缓存。worker通过状态/下次执行/租约索引选queued或过期running候选，不再扫描所有已完成任务；选中执行的任务仍可按需加载检查点恢复。

`GET /jobs`及`GET /jobs/:id?view=summary`返回共享`TaskSummary`，包括安全input/output摘要、checkpoint计数和historyCount，不含原始input/output/history/events/checkpoints。原`GET /jobs/:id`保留显式完整可见详情。前端列表/轮询使用摘要，选中或读取终态结果时按需详情，保留OCR全文/证据、历史和编辑入口。详见FE-40。

不会静默截断历史；history目前整体作为一个payload，run/event分页及统一任务订阅/隐藏页暂停仍属后续阶段。任务队列仍单worker，未声称解决R19-10的CPU队头阻塞。

## P1d：请求期限和提交语义

移除所有route默认55秒。每个外部/上传路由显式声明预算，上传接收和处理分段；上传接收10分钟，Fastify接收上限11分钟。六帧预览仍总55秒、API45秒单次，不借重构扩大模型等待。画面上传处理95秒、媒体处理120秒、链接预览65秒、字幕轨60秒、Provider测试65秒、波形125秒；底层子进程自身上限继续有效。

包装器只在入口阻止已取消请求，之后把signal交给可取消工作，不再在handler成功之后或catch中再次throwIfAborted覆盖业务结果。提交点清除deadline；文件上传先流式落临时文件，再probe/hash，事务前检查取消；已提交后的临时清理不改变成功结果。未修改“请求断开无法撤回已提交数据”的事实语义。

Node流的AbortError/ABORT_ERR只在signal已取消时还原为RequestStopped，业务错误不被覆盖；真实上传超时回归确认中文504而非英文400。覆盖真实socket慢multipart（虚拟时钟超过55秒）、提交前取消不落库、提交后超时/close仍返回原成功、cleanup失败、默认CRUD无统一期限、浏览器mock取消与迟到响应。媒体文件落库和材料关联仍不是单个联合事务，这是已列入后续的孤立资源风险。

## P1e：材料目录专用read model

追加测试发现，新规范化库若继续对材料列表调用全库read，会从旧版本240.90ms回退到1189.39ms，不能只展示四项改善。现将目录路由拆成独立薄模块，storage只读取材料、当前修订、当前句子readiness所需字段及练习版本元信息；只向Node传递所需字段，不装配句子词时间/原文大段，也不查询blanks、译文和学习历史集合。多查询共用一个DEFERRED快照。

工作流/搜索/排序/版本计数放domain纯函数，以Map/Set分组，直接复用clozeStageIssues。主管拒绝SQL维护JavaScript trim字符表、truthy分支和用x冒充句子的初稿，改为真实text/metadata投影。有关字段坏类型或主键不匹配返回中文错误，不悄悄造默认值。新回归覆盖无关blanks/history损坏不影响列表、相关坏行被拒绝，以及与旧算法对照的未确认/无音频/重叠/排除/metadata/归档和旧修订情况。

最终200材料列表9样本中位179.91ms；真实副本4条目录9.87ms、LTT副本4条目录4.84ms（后两项各1次，仅作流程检查）。三个库均以同一快照向起点归档handler比较整个data数组，逐字段一致。证据`reports/catalog-final.json`。

## 真实数据只读副本迁移演练

证据根目录：`~/claude-scratch/round20-20261029/`。`scripts/copy-real-readonly.mjs`用`new DatabaseSync(source,{readOnly:true})`打开个人DB，再VACUUM INTO副本，复制media/documents；不复制secrets或network。数据库复制29.95ms，连同文件718.30ms。仅新副本被新版本打开/迁移，个人源库未打开可写连接。

最终迁移实现的真实副本位于`real-copy-transaction/`；迁移含启动/备份/校验耗时**737.60ms**（早期`real-copy/`测量777.19ms，不作为最终实现耗时）。`quick_check=ok`、`foreign_key_check=[]`，旧表不存在。迁移前后计数：

| 集合                              |        前 |        后 |
| --------------------------------- | --------: | --------: |
| learners                          |         1 |         1 |
| materials                         |         6 |         6 |
| materialRevisions                 |        11 |        11 |
| segments                          |      1052 |      1052 |
| exercises / exerciseVersions      |     6 / 6 |     6 / 6 |
| blanks                            |      1167 |      1167 |
| sessions / sessionDrafts          |     3 / 3 |     3 / 3 |
| attempts                          |         7 |         7 |
| attemptCorrections                |         0 |         0 |
| learningItems                     |        28 |        28 |
| errorObservations / errorAnalyses |   29 / 29 |   29 / 29 |
| reviewCards                       |        28 |        28 |
| reviewAttempts / reviewEvents     |     0 / 0 |     0 / 0 |
| idempotencyReceipts               |         8 |         8 |
| translations                      |       274 |       274 |
| records（其中jobs）               |  91（20） |  91（20） |
| library shelves / entries / plans | 2 / 1 / 0 | 2 / 1 / 0 |

规范内容哈希（SHA256）：

- 状态前后相同：`2b702280ec53e2993a3f9ae611dc0c55e6532cc6986c041fcd51f662c6608039`。
- records原字段前后相同：`2a9ef0e6165d43704514622b46d6bbe6a32769dacd86204bc7b2e09530351ee8`。5个旧job各补inputVersion/runAttempt/events/history；因此包含新增字段的完整记录哈希会变化，不冒称字节完全一样。移除这些新增默认字段后哈希与原记录相同；本副本没有需归档的残留终态错误。
- 自动迁移备份独立只读核验：0600、schema1、91记录、上述两个迁移前哈希均一致、quick_check=ok；最终协调器生成的实际备份文件也再次核验，见`reports/final-auto-backup-check.json`。

迁移后另做实际应用查询：6材料中2份归档，4份活动材料详情返回6/225/87/0句；20任务摘要可读取。任务metadata JSON共67,242字节、最大11,981字节（旧20任务合计2,626,597字节）；370个checkpoint共2,501,034字节，history27,103字节、output10,536字节，均在独立payload。计数/哈希/耗时原件为`reports/migration-real-copy.json`、`real-copy-auto-backup-check.json`、`real-copy-operational-check.json`。正式字节统计见`reports/record-byte-measurements.json`，使用`length(CAST(json AS BLOB))`；早期operational报告的length(TEXT)是字符数，不能当UTF-8字节。摘要白名单整理后曾在`real-copy-final/`复演877.16ms；最终改为SQLite写锁协调后，又从同一v1快照复制`real-copy-transaction/`复演737.60ms，所有数量与原字段哈希继续一致（`reports/migration-real-transaction-final.json`）。

## 同一200×150合成库前后性能

旧版本从`692dd19`归档到`baseline-code/`；新版本使用本轮源码。相同不可变fixture：200材料、30,000句、29,850空、30,000译文、21任务（大OCR缓存），最后一份为待编辑草稿。fixture SHA256：`f801b865f4b945475ec3d877af8c362c261ec04b54734bad1c10691958c94d6c`，文件36,053,221字节，状态JSON29,483,467字节。

每项9次顺序Fastify.inject请求，中位耗时包含路由、domain、SQLite及JSON响应序列化；修改句子包含修改前领域详情读取，再PATCH保存整份修订的150句，其中一句文字变化。单句听写为一个正确答案，历史很少；没有外部API或浏览器渲染，不能当多人并发或大规模学习历史压测。两次使用独立DB、同fixture，启动/迁移不算请求时间。

| 指标                   | 旧中位ms | 新中位ms |   加速 |
| ---------------------- | -------: | -------: | -----: |
| 材料详情               |   165.92 |    10.13 | 16.38× |
| 任务列表轮询           |     5.13 |     0.98 |  5.23× |
| 提交一次听写           |   720.86 |    15.35 | 46.96× |
| 修改一个句子（含详情） |   702.69 |    26.42 | 26.60× |

该轮测量的新库迁移+启动5,255.84ms，计入独立指标；这次发生在迁移协调器最终改用SQLite写锁之前，不冒称最终协调器耗时。请求路径未因其后迁移协调变更而改变。任务摘要新增显式摘要字段，该fixture列表响应7,286→8,462字节，**本轮不宣称网络字节数缩小**；收益来自大payload物理隔离及索引查询。存储单测另证明只改选中句子+元信息（2次SQLite变化）、无关行字节不变、被破坏的无关行JSON不参与另一材料的读取/修改。

脚本`scripts/benchmark.mts`和原始9次样本`reports/benchmark-before.json`、`benchmark-after.json`均保留。审计阶段另一个29,440,307字节结构的独立微基准为read157.80ms/run344.64ms；它不是这组端点基准，未混为同一组数字。

补充全局路径测量（5次）：完整快照read旧139.13ms、新1042.89ms。材料列表旧240.90ms、中间回退1189.39ms、最终专用查询179.91ms。全库装配仍明显变慢，备份/全局命令及未改查询仍可能受影响；这是P2明确遗留，不冒称所有页面都已优化。旧/中间样本保留在`reports/global-reads-before.json`、`global-reads-after.json`，没有被最终目录报告覆盖。

## 4402测试项目备份与升级

原项目仍为`~/claude-scratch/ltt-test`。已先完整备份到`~/claude-scratch/round20-20261029/ltt-test-online-backup/`：437个文件、466,828,718字节，8.82秒；源服务未停止，复制全目录后用只读VACUUM INTO的一致SQLite快照替换备份DB，排除瞬态WAL/SHM。除DB和持续增长的app.log外435个文件逐字节核对一致；包括隔离项目原配置的私有副本，但不输出配置值或其哈希，备份目录0700，私有配置0600。备份库schema1、quick_check=ok。

备份保留4材料/7修订/619句/222空/608译文/2会话/1听写/1订正/1复习，59条records；书架/entry/plan为1/3/1，计划设置1份，前后保持（`reports/library-counts.json`）。只读核验报告`reports/test-project-online-backup.json`。这是在线一致目录备份，不冒称已停机冷备份。

由于旧4402无法从工具进程空间停止，原项目**尚未迁移/重启**。另从完整备份复制不含secrets/network的`ltt-test-shadow/`用于迁移及只读浏览器复验，不覆盖4402。影子副本的入口检查记录在最终验证节。此前`ltt-test-shadow-final/`复演1577.37ms；最终迁移协调器又从同一v1完整备份复制无密钥的`ltt-test-transaction/`演练**1418.77ms**，状态/59条records原始内容哈希均一致（`reports/migration-test-transaction-final.json`）；21任务元数据JSON从7,208,103缩为47,240字节，其余checkpoint/output/history保存在payload（`reports/migration-test-project-final.json`、`record-byte-measurements.json`）。

使用最终构建在127.0.0.1:4403临时启动上述无密钥副本（仅server，不启动worker）；健康检查确认schema2后，逐个打开原README中的19个唯一入口，1440/390两种宽度共38次检查。最终全部HTTP页面成功、无横向溢出、无接口错误/意外控制台错误。未完成A练习进入页面后会自动保存草稿，脚本的GET/HEAD只读策略故意拦截了两次PATCH，保留这两条预期blocked-by-client记录，不冒称完全零控制台记录。没有提交任何新听写、订正或复习。

浏览器后重新读取整个状态及59条records，SHA256分别仍为`19d20c6f7e32c43eb47cf99e0427a933f995b1a3c53cdccbc3f0dfc97931ab96`和`eff6c9fdf92116ba22cb0cfa5b64683d22c1bc68c7e5a2e0fc49204f4a4ca812`；1书架/3entry/1计划均在，quick_check=ok/foreign_key_check=[]。计划记录日期是10-23、检查日期10-30，今日空状态不等于旧计划丢失。临时4403已停止，旧4402继续在线且健康接口仍报告schema1。

复验脚本`scripts/check-project-pages.mjs`、`check-final-project-state.mts`，报告`reports/project-pages.json`、`project-state-after-browser.json`，38张截图在`shots/page-*-1440.png`和`page-*-390.png`。主管亲自看了1440材料库、390本地材料总览及任务页截图；任务页全长截图保留，另从原截图派生`shots/project-tasks-390-top.png`等顶部裁片，便于阅读。早期因小数进度失败的报告/38图另留`project-pages-before-progress-fix/`，没有覆盖错误现场。以上副本验证不能替代原4402的停机迁移。

宿主终端停止旧实例的命令：`bash ~/claude-scratch/ltt-test/scripts/stop.sh`。停止并确认4402端口关闭后，必须先`cd ~/listening && source ~/.nvm/nvm.sh && pnpm build`，再用最终构建启动（启动会自动迁移）：`bash ~/claude-scratch/ltt-test/scripts/start.sh`。当前工作树若需要重新构建，应先停止旧实例，避免旧后端读到新静态文件。重启命令为`bash ~/claude-scratch/ltt-test/scripts/restart.sh`；日志`~/claude-scratch/ltt-test/app.log`。本文不表示这些停机/启动命令已经从宿主成功执行。

## 最终验证、提交和后续

根目录全量首次单测发现server.test仍断言列表含完整OCR output，已按新摘要/详情契约修正测试；没有改生产代码伪造旧DTO。集成过程中CTC生成的合法可选undefined被过严JSON校验拒绝，已修复通用对象JSON语义并增加回归。前端hook重构中一次check观察到中间态未完成符号，不作为最终结果。另一次全量单测实际捕获原侧边锁文件在open(wx)后、JSON写入前可被另一启动进程读到的竞争；失败原件保留`reports/full-unit-lock-race.log`，没有靠重跑掩盖。最终改用SQLite写锁覆盖备份/迁移并重查版本，barrier并发用例与备份文件篡改回归均通过。

真实项目入口检查另外发现任务进度的合法小数秒（545.2373125）被新摘要解码器错误当成整数，导致GET /jobs返回400；不能因为合成fixture全绿就认为迁移可发布。已按现有单位语义修复：通用进度单位接受有限非负number并保留原值，词/句及整数毫秒继续严格校验；补摘要单测、真实HTTP列表/轮询及移动端显示回归。修复不修改或重新迁移现存任务数据。

最终命令原文摘要：

```text
pnpm -s check
Domain dependency boundary: OK

pnpm -s test
Test Files  98 passed (98)
     Tests  716 passed | 2 skipped (718)
  Duration  14.93s

pnpm build
Domain dependency boundary: OK
ESM ⚡️ Build success in 229ms

pnpm exec playwright test
113 passed (5.3m)
```

两个跳过用例是既有可选文档工具集成测试：未设置`LISTENING_TEST_DOCUMENT_TOOLS=1`或`LISTENING_TEST_OCR_IMAGE`；没有跳过本轮存储、迁移、任务或请求语义回归。构建仍有既有前端chunk超过500kB提示，构建成功，没有在本轮修改打包策略。

根目录只执行check/test。为保护4402旧实例，完整build和Playwright在`~/claude-scratch/round20-20261029/verification-code/`执行；源文件逐个SHA256核对相同，工作空间依赖通过同一node_modules链接提供。测试端口4319、临时数据目录、mock provider，不读取测试项目密钥；源代码及最终构建产物保留于镜像，根目录dist仍匹配旧4402。日志：`reports/full-check-final.log`、`full-unit-final.log`、`full-build-final.log`、`full-e2e-final.log`。

首次完整浏览器运行102通过/10失败：终态翻译未刷新、OCR重试计数仍从旧详情字段读取、摘要删除入口丢失、详情选择造成卸载重复读取、草稿测试未显式打开详情、旧OCR mock漏GET摘要/详情、请求状态定位器不唯一，以及AI转写标签测试停在错误页面。均有代码/契约mock或测试动作的实际修正，未加retry。定向10项先9通过，最后标签用例改为实际创建并发布练习后进入overview，单项通过；随后全量112通过（5.4m），仍被真实副本的小数进度问题挡住发布。最新完整运行增加该问题回归后**113 passed (5.3m)**；配置retries=0，timeline-navigator四项通过。所有首次失败的日志、trace和截图均保留，没有以相同代码反复重跑取一次绿。

最终仅对本轮97个改动路径做Prettier检查；四份改动文档单独格式化，未运行仓库全量format。`git diff --check`通过。源码镜像与根目录非文档源文件逐个SHA256一致；文档最终定稿后同步至镜像，不再重复未变化代码的测试。完整工作树差异及新增文件另保留为`~/claude-scratch/round20-20261029/review.patch`，路径清单与SHA256见`reports/review-patch.json`，便于在只读Git环境中审查。

没有新提交hash：`.git`只读阻断stage/commit，未使用替代gitdir绕过限制。计划的合入边界为持久化/迁移、聚合热点、任务摘要及Web契约接入、请求语义、验收文档；只有整合版本的全量验证能据实报告，未宣称已经逐提交验证。

下一轮优先P2（剩余全局查询/复习批量读取、完整快照成本、真实学习历史规模基准与联合命令）；随后P3（RunContext、统一安全错误映射、历史分页、CPU/IO资源队列）和P4（统一任务订阅及材料页面用例拆分）。不在本轮为降低LOC机械拆播放器、换ORM或一次重写所有应用层。
