# 第二十一轮验收：提交分期成果、消除交互路径的全库装配

本轮从 `692dd19` 之后的第20轮未提交工作区开始，先提交并独立验证全部97个路径，再实施查询、解码和错误边界修复。最终实现提交为 `dfab604`；之后的提交仅维护本验收及计划文档。所有数据、性能报告、构建镜像和日志保留在 `~/claude-scratch/round21-20261030/`，未加入仓库。

## 范围与协作

- 继续使用 luna_worker：领域/SQL读模型、快照分析与实现、记录codec与基准分别分配，文件所有权不重叠。主管审查全部diff、整合跨层调用、提交和执行最终验证。
- 审查时退回或修正了：复习队列先limit再过滤、跨材料独立成功遗漏、没有历史错误的收藏项复习成功遗漏、祖先版本只追一层、导出逐句查库、回顾进度加载过多、SQL占位符超限、未校验泛型JSON、解码器丢扩展字段、缓存触发器冲突策略及重排期间临时位置冲突。
- 没有读取、复制 `secrets.json`，没有调用真实模型服务，没有读写个人真实数据目录。旧版基准也只使用合成数据。
- 没有改Windows；没有push、改写历史、stash、reset或clean。只stage明确路径。所有提交均带规定尾注。

## 第20轮分期提交与逐笔验证

合同/调用者必须同步的修改合并为可编译的检查点。P1a的实体迁移与任务物理拆分共享schema和持久化实现，不能在中间提交留下会覆盖分离结果的旧更新方法，因而放在同一笔；TaskSummary的服务端与Web消费者也作为一个契约切换提交。提交路径清单与逐笔结果见 scratch `reports/commit-verification-manifest.json`。

每笔提交均执行：

```bash
git worktree add --detach ~/claude-scratch/round21-20261030/worktrees/<hash> <hash>
pnpm install --offline --frozen-lockfile
pnpm -s check
pnpm -s test
git worktree remove ~/claude-scratch/round21-20261030/worktrees/<hash>
```

离线安装使用scratch内可写pnpm store，不修改系统store。每笔的 `reports/<hash>-{install,check,test}.log` 和 `<hash>-verification.json` 保留，验证工作树均已移除。第一笔真实提交 `8835dfc` 成功写入git，之后才开始第21轮实现。

| 提交      | 内容                           | 独立check | 独立单测                     |
| --------- | ------------------------------ | --------- | ---------------------------- |
| `8835dfc` | P1契约边界                     | 通过      | 666 passed / 2 skipped (668) |
| `e531d46` | P1a/任务物理拆分迁移           | 通过      | 696 passed / 2 skipped (698) |
| `75d5dd8` | P1b聚合事务                    | 通过      | 699 passed / 2 skipped (701) |
| `bc9a40a` | P1d请求期限/提交结果           | 通过      | 707 passed / 2 skipped (709) |
| `6bd6420` | P1c TaskSummary传输切换        | 通过      | 714 passed / 2 skipped (716) |
| `8530487` | P1e材料目录                    | 通过      | 716 passed / 2 skipped (718) |
| `aa8c044` | 第20轮审计与验收               | 通过      | 716 passed / 2 skipped (718) |
| `41c78bd` | 未知异常500及错误编号          | 通过      | 723 passed / 2 skipped (725) |
| `558b459` | 集合codec/准确边界类型         | 通过      | 732 passed / 2 skipped (734) |
| `e400297` | 窄列单次解析快照               | 通过      | 739 passed / 2 skipped (741) |
| `609c4cd` | P2强制scope/SQL查询/复习批处理 | 通过      | 764 passed / 2 skipped (766) |
| `7c0afa8` | 事务快照块缓存                 | 通过      | 775 passed / 2 skipped (777) |
| `de9f934` | 已知输入400/冲突409            | 通过      | 782 passed / 2 skipped (784) |
| `370a644` | 大历史fixture与跨版本基准      | 通过      | 784 passed / 2 skipped (786) |
| `dfab604` | 按分类器能力计算成功证据       | 通过      | 790 passed / 2 skipped (792) |

## 查询边界与热路径

不带作用域的 `SqliteStore.read()` 和 `run()` 已从类型和运行时接口中移除。完整状态明确叫 `readFullSnapshot()` / `runFullSnapshot()`；归档导入导出仍保留完整状态能力。`UnitOfWork` 同样强制 `StateQuery`。测试种子可显式使用完整接口，生产业务代码不能悄悄退回全库。

`scripts/storage-boundaries.ts` 在 `pnpm -s check` 中检查AST：限制完整快照方法、别名/解构引用、字符串索引引用和内部块读取入口，只允许存储装配、备份和合成基准的精确白名单模块。普通路由、worker、domain及runtime业务模块不在白名单；对应边界测试覆盖新增违规会失败。

同一AST统计口径，排除测试，只统计server、worker、runtime、domain、storage中接收者为store/unitOfWork的直接调用：

| 指标                         | 第20轮最终代码 aa8c044 | 本轮最终实现 |
| ---------------------------- | ---------------------: | -----------: |
| `read/run`等直接调用总数     |                     63 |           49 |
| 零参数 `read()`              |                     53 |            0 |
| 少于2参数的直接 `run()`      |                      5 |            0 |
| 普通业务中的显式完整快照调用 |    0（当时仍隐式读取） |            0 |

这不是“所有查询都变为O(1)”的声明：错题分组和统计仍需处理请求范围内的学习历史，当前尚未实现完整历史分页。证据为 scratch `scripts/census-state-calls.mjs`、`reports/state-calls-before-aa8c044.json` 和 `state-calls-final.json`。全库API仍存在于归档边界，不能将上表误读为备份也不读取全库。

具体变化：

- `state-query.ts` 声明exercise、修订元数据、会话提交/列表、错题、学习项、复习批次、今日计划、统计和删除检查等目的；SQL selector按职责分成history、library、operations、statistics、deletion小模块，共用批处理与selection builder。
- 练习页、修订查找、翻译、任务提交和各worker步骤读取目标聚合。`stateVersion` 使用 `json_extract` 标量查询；原位置是错误总结提交接口，不是轮询，但也不再装配状态。
- 会话列表在SQL筛选、计数，避免解析10000次作答；复习队列在SQL完成状态、到期、归属和可练性筛选后limit。复习音频/祖先词级证据和处理参数批量读取，不再每张卡全库读取。
- 今日计划在SQL选目标日期、书架与相关复习版本，只加载计划需要的学习进度；统计与历史按学习者、日期及筛选条件查关联行。
- 听写联合提交加载目标会话，以及响应中全学习者错题分组所需的历史；该响应目前仍随学习历史增长，并非只处理本句。保留幂等回执、原答案与订正分离、其他情境的独立正确证据；关联使用Map索引，不装配完整材料库快照。
- 讲义导出按涉及版本加载译文并建立Map，消除逐句完整读取；没有改变讲义产品选项。

## 完整快照profile及修复

对第20轮200材料×150句、90668行的同一数据库副本分析，实体JSON约28.4MB。`profile/snapshot-profile.json` 中，第20轮完整读取实测中位1017.43ms（上一轮独立报告为1042.89ms）：宽列SQL读取/封送482.49ms，逐行解析与校验359.93ms，再次解析装配116.69ms，递归状态校验154.83ms。各分项是独立采样、存在重叠，不能相加冒充端到端耗时；排序仅约6.99ms，并非主要原因。

第一步只取4列、只解析一次，完整读取约285–291ms；仍受90668行跨SQLite/JS边界成本影响。第二步维护每块最多1024行的派生快照表，完整读取按块取JSON与主键/位置sidecar。`state_rows`仍是唯一事实来源；所有常规事务在提交前刷新脏块，源行、脏标记和派生块一起回滚。外部SQL产生的脏块在只读快照中于内存重建；读取不会升级为写事务，也没有共享可变JS对象缓存。

缓存格式版本为2，与数据库schema2分开。初始化/重建和新增查询索引各自在事务中完成。验证保留主键一致性、实体类型、顺序、未知数组和非有限数检查；不以关闭校验换取速度。回归覆盖跨连接、真实子进程写入、回滚、崩溃后脏标记、删除最后一行、跨块移动、合法重排、UPSERT触发器和有界索引访问。

在该旧fixture上的真实 `SqliteStore` API复测：首次缓存初始化968.71ms，完整快照7次中位161.67ms，单句写入7次中位44.19ms；源行和缓存行均90668，提交后脏块0，内容一致。证据：`profile/profile-store-api-snapshot-cache-v3.json`。上一轮公开旧版基线139.13ms：本轮仍高约16.2%，**小历史fixture的严格≤139ms目标未达成**。大历史fixture的最终对比单列在下一节，不能混用两份数据。

## 有大量学习历史的同源基准

fixture由 `scripts/fixtures/round21-history-generator.ts` 生成：200材料×150句、10000次作答、3000学习项/错题/分析/复习卡、1000次正确复习及调度事件、21个带大checkpoint/history的任务。191份材料已发布、9份可编辑；64个词条，情境偏移和回执有效。共享10分钟8kHz PCM16静音音频用于真实备份I/O。没有提交47MB生成JSON、数据库、媒体或用户记录。

`scripts/benchmark-history.ts` 对目标源码的每个跟踪文件逐一验证Git blob，再在目标代码/tsconfig下运行相同Fastify inject请求。旧版严格为 `692dd1939fb9003e7bb66b459b6ac6c30b7ba140`，新版为最终实现 `dfab604766baa5b658f58062b43a4c3f7ae19f9a`，后续仅文档变动。首次样本计入，不单独预热；每个读写3个样本取中位，提交/编辑使用不同会话/修订，编辑payload在计时前准备。备份计时包含实际快照、媒体读取、哈希及ZIP压缩，不是入队耗时。

单位ms，3个样本的中位数：

| 指标                             |  692dd19 | dfab604 |
| -------------------------------- | -------: | ------: |
| 材料详情                         |   369.17 |   27.43 |
| 练习页入口                       |   768.06 |   38.43 |
| 提交一次听写                     | 59314.28 | 1736.72 |
| 修改一句（修订提交150句payload） |  1015.68 |  119.71 |
| 复习队列20卡                     |  7863.88 |   82.90 |
| 今日计划                         |   682.23 |  181.37 |
| 会话列表                         |   389.66 |   11.58 |
| 会话详情                         |   743.47 |   29.83 |
| 任务轮询                         |    13.52 |    1.23 |
| 完整快照                         |   327.66 |  285.10 |
| 备份导出总耗时                   |  2142.19 | 1963.61 |

fixture为47739836字节，SHA256 `702bb6e54da4e919019771c497fc3cead80a21637474b6f08cdd1f71ae719032`；原始报告 `history-benchmark/old-quiet3-692dd19.json`、`new-quiet3-dfab604.json`，比较报告 `final-comparison.json`。所有测量状态200，两版各3次提交和3次编辑全部落盘。原始7接口投影按下述规则比较后等价。

setupMs（创建runtime、一次性灌入整个fixture、初始化计划、API ready）旧 8.93s、新 24.26s，批量初始化成本增加。它不是普通启动或请求耗时；本轮未分项归因，后续需单独优化大批量装载。没有将这项成本混入交互请求或忽略它。

第一版实现370a644的同源基准仍测到submit中位12805.26ms，未把这个结果当作交互可用。额外只发出1个新提交做profile：13713.9ms总耗时中，`analyzer.inspect`调用8004次、累计11839.3ms（约86%）；scope加载1442.7ms、保存252.8ms。证据为 `history-benchmark/profile-submit/profile.json`。错误历史为已有“拼写差异”表单组重扫全部成功作答，但“正确目标机会”分类器只能产出名词复数/动词词形两个标签，绝不可能为拼写差异组产生匹配证据；这才是本次剩余主因。

后续独立修复准确声明分类器可产出的标签，并只为可匹配且最终请求的组计算成功证据。返回的观察、订正、独立成功和复习计数保持语义；没有为某个fixture单词打特判，也没有引入全局语言结果缓存。最终代码重新通过全量检查及浏览器测试后再测新版，原370a644中间报告保留。该fixture不覆盖大量词形分类组与完全不同句子上下文的语言分析最坏情况，后续仍需优化全学习历史响应的分页/读模型，不能据此声称所有历史形态的提交都恒定耗时。

比较时保留原始响应投影：两次生成的每日计划/任务UUID不同，因此只比较稳定的练习/复习目标ID与数量；21个任务时间戳完全相同，旧records碰巧升序、新窄查询明确倒序，比较核对ID集合、状态/类型计数，顺序变化另列，未称原始hash全部相同。

## 存储解码与HTTP错误

`record-codec.ts` / `record-repository.ts` 不再把未校验JSON直接 `as T`。集合注册表配合准确decoder；原始泛型查询只返回unknown，需要调用方传decoder后才能取得类型。runtime按集合定义decoder，检查字段与上下文并保留未知扩展字段，避免无声丢数据。PRAGMA结果使用共用行解码。任务checkpoint可先作为unknown读取，业务恢复点使用对应schema校验。

坏数据库记录在读取边界带collection/id/字段路径报错；不把它误归为用户请求Zod校验失败。未知HTTP异常统一500，返回中文重试说明和UUID错误编号，详细堆栈只进入经脱敏的服务端日志；请求体、header和URL查询参数不进入该日志。已知参数错误400、版本冲突409、上游超时/不可用保留504/502。ZIP/manifest/归档记录输入在备份验证边界转为中文400，磁盘故障、损坏持久化配置仍500。

新增单元/HTTP回归覆盖正常及损坏记录、decoder上下文、扩展字段、原型键、未知异常、已知输入错误与冲突。浏览器新增 `server-error-feedback.spec.ts`，通过 `page.route` 模拟500并确认中文错误编号可见，不调用真实服务。

## 迁移演练与保留测试项目

只从保留的 `~/claude-scratch/round20-20261029/ltt-test-online-backup/listening.sqlite` 只读打开DatabaseSync，使用 `VACUUM INTO` 生成schema1基底，再复制明确的media（包含video-cache）、documents、exports目录。没有复制secrets、网络/解析配置、日志或脚本；原R20完整备份保持不动。schema1基底9465856字节；同一基底分别由aa8c044和最终dfab604迁移，比较规范化内容。

| 项目                       |           schema1输入 |       最终schema2输出 |
| -------------------------- | --------------------: | --------------------: |
| 材料                       |                     4 |                     4 |
| 文字版本                   |                     7 |                     7 |
| 句子                       |                   619 |                   619 |
| 挖空                       |                   222 |                   222 |
| 译文                       |                   608 |                   608 |
| 会话 / 听写提交 / 复习记录 |             2 / 1 / 1 |             2 / 1 / 1 |
| 常规records（其中任务）    |              59（21） |              59（21） |
| 状态的物理存储             | application_state 1行 |     state_rows 1490行 |
| 任务分离中间数据物理存储   |      内嵌在旧任务JSON | record_payloads 908行 |
| 派生完整快照               |                    无 |         22块、dirty 0 |

最终报告 `elapsedMs=1496.60`，自动备份9465856字节，可只读打开为schema1、application_state=1、records=59；路径见 `migration-rehearsal/attempt-03/reports/final-migration.json`。最终副本health为 `{status:'ok',database:'ready',schemaVersion:2}`，缓存blockSize=1024、formatVersion=2。

迁移前后、以及与R20实现迁移结果一致的内容SHA256：AppState `3329457dbc27ab759f9da9dfc9f6b9b979ec278e0e88fcbc29fcfedde4f569ff`；normalized records `c1aeb08b45717e0f79583186932616ce728a10901a1a1d489c620e0da1dd5c01`。源备份数据库在attempt03执行前后均为 `e6645f8406414c6c11bfb3deec5fceb65ea9f1ec3cc963566571bb744690e721`，size/mtime均未变。1490实体行、908payload是规范化后的物理数量，不能说旧schema1已有这些表。

README对应材料A三版本、B/C/D、完成的会话、书架/导出、计划、错题、复习、任务及设置共20个API GET-only inject全部200，无监听器/worker、无外部服务调用。原报告在 `migration-rehearsal/attempt-03/reports/readonly-inject-schema2.json`；这是隔离副本的API验证，**不等于原4402已升级，也不是本轮逐入口浏览器截图验收**。

旧学习归档 `final-project-backup.zip`（SHA256 `6975d0f940f71a410fbcfe7bf16308ccf1f51596c22a11ace6f91adb54327f13`）在新的空目录validate/apply成功，恢复4材料、7版本、619句、222空、1作答、2会话、4媒体文件、3原始文档记录/2不同文件；ZIP哈希不变。证据：`migration-rehearsal/attempt-02/reports/legacy-backup-restore.json`。此验证执行于370a644，之后只有纯domain成功证据计算变动，backup/storage代码未变。

第一次scratch演练的旧版迁移已完成，但报告脚本错误地将undefined纳入canonical hash，脚本检查失败；已修正脚本，在新副本复验，失败现场保留。这是演练脚本问题，不冒称迁移失败或覆盖原数据。

最后在所有实现检查、单测、构建、全量Playwright与最终性能测量通过后，实际执行 `bash ~/claude-scratch/ltt-test/scripts/stop.sh`，退出码1。原PID361682保留，4402停止前后均健康/schema1，**原测试项目未升级**，未在根目录执行build。server/worker dist的SHA256与mtime在停止尝试前后完全相同。

原因已具体核实：旧launcher/server/worker的 `/proc` NSpid只有宿主PID，当前执行进程有宿主PID和子命名空间PID两层；同为UID1000，但 `kill(pid,0)` 返回ESRCH（errno3），当前子PID命名空间无法寻址祖先中的进程。不是删PID文件或更改脚本权限能够解决的旧PID问题；当前工具没有在宿主PID命名空间执行信号的能力。没有尝试nsenter、权限提升或绕过沙箱。所需能力是在旧实例所在PID命名空间执行同UID停机命令。

scratch脚本已修正：stop在PID仍可见或端口仍健康而无法发信号时保留PID并失败；start先探测4402健康，避免跨命名空间时重复启动/覆盖PID。`bash -n`通过，restart的set-e会传播停机失败。项目README改为先停成功、再构建，避免旧实例仍运行时覆盖dist。现场证据 `reports/4402-pid-namespace.json`、`4402-final-stop-attempt.json`；R20完整备份不变。

在具备上述宿主执行能力的环境中，升级顺序为：

```bash
cd ~/listening
source ~/.nvm/nvm.sh
bash ~/claude-scratch/ltt-test/scripts/stop.sh &&
  pnpm build &&
  bash ~/claude-scratch/ltt-test/scripts/start.sh &&
  curl -fsS http://127.0.0.1:4402/api/v1/health
```

必须先确认stop成功；健康应为schemaVersion2。之后检查项目 `migration-backups/` 自动schema1备份、4材料/619句/222空/21任务、A三修订/C完成会话/书架/计划/错题/复习入口及导出文件。可与本轮隔离副本的迁移哈希/数量报告核对；原4402目前仍提供旧版服务，不能将隔离验证写成已上线。

## 最终验证

最终实现dfab604：

```text
pnpm -s check
Domain dependency boundary: OK
Full snapshot boundary: OK

pnpm -s test
Test Files  111 passed (111)
Tests       790 passed | 2 skipped (792)

pnpm build
ESM Build success

pnpm exec playwright test
114 passed (5.3m)
```

根目录最终检查/单测见 `reports/opportunity-check.log`、`opportunity-test.log`；dfab604独立worktree同样790通过/2跳过。构建和浏览器全量在 `final-mirror` 执行，日志 `reports/final-mirror-build-dfab604.log`、`final-mirror-playwright-dfab604.log`。Playwright retries=0，全部首遍通过；timeline-navigator四项、新错误编号反馈、桌面/移动流程都通过。此前370a644也全量114通过；之后因新增domain修复，按新代码重新完整验证，不是为掩盖不稳定测试而重跑。

最后将仅文档变动同步到镜像，逐个跟踪文件以SHA256核对根目录与镜像；结果存 `reports/final-source-sha256.json`。所有实现提交已独立验证，文档提交也执行相同worktree验证；最终记录外置，避免文档自引用自身提交hash。

## 后续与限制

P2的交互全库读取、复习批量证据及大历史基准已经完成；P3仅提前完成安全HTTP错误映射。没有趁本轮继续增加产品功能或机械拆分播放器。

仍留下一轮：小历史完整快照继续接近139ms目标；历史/任务run和event分页；worker RunContext及handler registry；CPU/IO队列需先做资源基准；前端统一任务订阅/可见性暂停与材料页用例拆分按P4及前端所有权另行推进。部分HTTP schema接受小数时间而领域层要求整数，当前会被领域校验拒绝，并非合法持久化数据；后续统一边界schema。
