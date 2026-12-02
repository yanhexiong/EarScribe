# 第33轮验收：派生数据统一生命周期与后台重建

本轮不改变权威数据结构，不修改语言分析结果或 OCR/ASR。schema 从 5 升到 6，只统一可丢弃派生数据的管理。4402、部署 worktree 和前端 worktree 未操作；所有数据实验在 `~/claude-scratch/round33/`，未读取 secrets，也未写用户真实数据目录。构建仅在隔离目录进行。

## 实现与生命周期

- `DerivedDefinition` 声明名称、指纹版本、源实体依赖、派生依赖、清空、事务内增量维护、带游标的批量重建。`DerivedRegistry` 统一拓扑排序、版本检查、状态、进度和续跑。`derived_meta` 取代 `history_meta` 与 `statistics_projection_meta`，状态为 stale / rebuilding / ready。
- `target_evidence`、history、statistics 都通过 `createDerivedDefinitions` 注册。history、statistics 等目标证据完成后再扫描，避免反复做同一份语言分析。三者的相关源码纳入自动指纹，版本变更逐级失效。
- 启动只比对版本，不做全历史分析。worker 的 `derived_rebuild` 任务每批最多处理 25 个来源行，批次之间让出事件循环；有可执行的本地 OCR/ASR 时先让出任务队列，跨进程本地推理租约占用时等待。
- 首批的清空、每批数据写入及游标推进都在一个短事务内。中断不会提交半批，重试从最后提交的游标继续；首次 stale→rebuilding 才清空，不在续跑时清空。
- 全量恢复只将注册项标记 stale。worker 每次取任务前确认重建任务存在，因此恢复删除了旧任务记录也会重新排队。同代失败/取消的任务不会被悄悄自动重试，用户通过处理任务页重试。
- 源数据及相应派生增量在同一个写事务提交。批次按 ID keyset 读取事务内的最新来源行，按来源删除/覆盖投影；游标之前新插入的作答立即由增量钩子计入，游标之后的作答再次扫描也是替换，不会重复计数。材料删除沿同一变更集合进入各声明的增量清理钩子。
- 缺失的目标证据保持按需计算。历史/统计未就绪时，相关 GET 返回 HTTP 503、`derived_rebuilding` 和进度，避免把半份数字当结果；即使错词页没有源记录也先检查就绪状态。进度包含前置派生数据的进度，避免目标证据计算期间一直显示 0%。提交听写不依赖这些列表就绪。
- 今日（统计）与错词页沿用 notice，显示“正在整理历史记录（xx%）”，每 2 秒重试只读请求，离开即清理计时器；提供处理任务入口。当前归纳与错词共用 `/errors` 页面，并不存在三个独立页面；三项 API 均分别验证。没有改视觉规则或添加页面。

新增一种派生数据时，写一个实现上述字段和函数的声明模块，并在 `createDerivedDefinitions` 加一项；无需再写启动检查、版本表、恢复失效、任务或轮询逻辑。若该声明需要新物理表，其 DDL 仍按正常 schema 迁移管理，不在声明执行过程中暗改数据库结构。

重复生命周期代码按旧文件具体范围统计，删除 **174 行**：storage 109 行，runtime history/statistics 65 行。这里只统计重复的版本/初始化/失效/同步重建包装/旧元数据管理，不把移动的业务算法、解码去重或测试删行算进去；新注册表、异步任务与回归测试是新增代码，未宣称总代码量下降。

## 启动顺序

1. 正式启动器启动 server。
2. server 打开数据库；必要的 schema 升级仍先备份、在单事务迁移并校验主数据，完成后才监听。普通的已是 schema6 的库不做全量迁移校验。
3. 初始化轻量注册表：比较版本，标记 stale，登记重建任务；组装 API，开始监听。
4. server 发出既有 ready IPC 消息，启动器再启动 worker，避免两个进程同时争抢迁移。
5. worker 领取重建任务并分批执行。材料/练习/提交等非派生读模型功能可用；统计与错词读模型明确显示整理状态。
6. 各项完成后设置 ready，页面自动读到完整结果。

## 正确性、升级与旧备份

`comparison.json` 与 `compare-derived-exports.mjs` 对 40k fixture 和 LTT 副本分别比较 history target 的 lexicalKey/formTag/contextKey、`/stats`、`/error-groups` 和 `/errors` 前三页：共 12 个文件逐字段差异 **0**。仅忽略 JSON 对象键顺序，数组顺序与值不归一化。旧版基线为 f5bcb2e；新版显式批次完成后取数。

`migration-acceptance.json` 记录 LTT 只读 VACUUM 副本实际 v5→v6：初始化 1.166 秒，自动备份存在且仍为 v5；state_meta 1 行、state_rows 1490 行、非任务 records 38 行、非任务 payloads 0 行，数量与 SHA256 全部一致。3 项注册状态起初 stale，128 行实验批次共 4 批、0.550 秒后 ready。正式 worker 使用 25 行批次，勿混淆计时。

旧 schema1 逻辑 ZIP（18,541,440 bytes）实际 validate/apply 成功，恢复 4 份材料、1 次作答；三项先 stale，显式重建 3 批约 9 ms 后统计/归纳/错词均 200。恢复回归同时检查自动排队；逻辑备份只导出权威状态/记录，不包含派生表或 derived_meta。

旧程序拒绝 schema6；回滚代码必须配套恢复升级前 schema5 的物理备份，不能只回滚程序直接打开 v6。派生表可丢弃，因为所有值都可从权威来源、分析器指纹重新获得，不承担作答、复习或用户编辑的唯一存储。

## 测量与真实进程

完整的启动、重建、续跑、新作答与指纹变更数据见 `real-process-probe.json`。由正式 `pnpm start` 启动，仅监听 127.0.0.1:4405；测完停止。指纹实验仅修改隔离镜像中已纳入指纹的源码注释，不改分析算法。

| 场景                                                          |     实测 |
| ------------------------------------------------------------- | -------: |
| 40k、v5→v6，正式 `pnpm start` 到 health（含安全迁移）         | 29.586 s |
| 指纹失效，优化静态文件插件前 `pnpm start` 到 health           | 10.590 s |
| 指纹失效，最终依赖补丁后 `pnpm start` 到 health               |  5.969 s |
| 同版本续跑，`pnpm start` 到 health                            |  6.032 s |
| 指纹失效，同一个正式启动器 `node scripts/start.mjs` 到 health |  1.044 s |
| 同版本续跑，`node scripts/start.mjs` 到 health                |  1.182 s |
| 指纹失效，后台任务登记到完成                                  | 74.225 s |
| 其中重建执行阶段（progress.startedAt→finishedAt）             | 73.206 s |
| 50行实验批次显式全量重建（与 worker 的25行批次不同）          | 54.909 s |

**严格按 `pnpm start` 计时，≤3秒未达标。** 模块导入剖析发现 `@fastify/static` 的目录列表辅助模块在顶层调用 `os.cpus().length`，仅为设置并发数，在本机耗时4.877秒（按CPU profile的timeDeltas加权，不能以采样次数比例代替时间）。使用pnpm的受控补丁改成Node24的 `availableParallelism()`；frozen离线安装实际只替换这一个包，新增回归禁止插件启动时枚举CPU。未替换静态文件服务、未全局改写os API。pnpm CLI自身的fast-glob也在顶层枚举CPU；同机 `pnpm --version` 实测5.013秒，独立计时另存 `pnpm-cli-overhead.json`。应用启动器本身已在约1秒可用，仍明确保留pnpm模式未达到3秒的偏差，不以减掉估算值冒充实测，也未修改沙箱外的全局pnpm。

首次强制中断实验暴露旧worker仅设置stopping，仍继续长任务，导致SIGKILL后等待60秒租约。已增加批间停止检查：保存本批后把同一任务排回队列并释放租约。最终 `graceful-stop.json`：SIGTERM退出151ms，无SIGKILL，游标75保留，重启同一任务推进到100约857ms；再次停止101ms。`node-launch-probe.json`：停止102ms，游标50保留，重启同一任务推进到75约870ms；最终停止101ms。两个临时服务均已停止，4405连接拒绝。最早失败/强杀探针报告保留，不当作最终正常停止结果。

重建期间通过真实HTTP新建会话并提交一次错答，源作答40000→40001；整理后submitted=40001、wrong=3001、correct=37000、distinctErrors=3001。对这一份包含新作答的源数据，重新VACUUM复制并强制清空/全量重建，2196个50行短事务、56.752秒；与真实后台完成的统计、分组、错词前三页共5份业务响应逐字段差异0（仅排除requestId这类传输信封）。脚本与报告在 `round33/oracle/`。同一事务增量写和游标前插入、源修改回滚、失败/重试/取消/停止还有独立单元测试。

真实截图在 `~/claude-scratch/round33/shots/`：统计整理、共用的归纳/错词整理、处理任务进度各一张1440×900视口图，另有390宽错词页。未用page.route伪造这些现场；3个API均实返503，页面错误0、390宽scrollWidth=390。复查截图后额外修正今日右栏的“0到期/没有到期复习”占位，改为统计就绪才显示。任务图等待实际任务及进度加载后才截取，未把加载中图片当进度证据。

## 验证与交付

根目录 `pnpm -s check` 通过，包含领域、完整快照、跨包和设计变量4项边界。完整Vitest最后一轮179文件、1075通过、2既有跳过；Python `unittest discover -s scripts -p 'test_*.py'` 69通过。审计脚本兼容性另有定向回归，且已包含在这次完整单测中。

验证中两条翻译测试夹具曾以runFullSnapshot写入译文，导致正确触发全缓存失效并让启动任务占据单次worker执行；已改为正式路径使用的修订scope写入，不改业务断言或生产行为。审计脚本同样等待指定任务完成，不把派生任务的一次claim当成OCR/导出完成。

准确交付 HEAD、隔离 build/完整 Playwright（retries=0）、根目录与镜像源码 SHA256 核对及日志记录于 `~/claude-scratch/round33/final-validation.json`；只有 commit 等于交付 HEAD 且 overallExitCode=0 才视为最终全绿。

部署由用户执行，4402 本轮不升级。部署先执行 `pnpm install --frozen-lockfile` 应用已登记的依赖补丁，再在部署目录构建，部署包含 schema6 的最终提交并正常启动 server+worker，保留升级前自动备份；首次后台整理期间观察处理任务页，失败在该任务重试，不删除权威数据。
