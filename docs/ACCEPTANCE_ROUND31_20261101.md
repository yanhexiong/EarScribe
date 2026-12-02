# 第31轮验收：目标语言证据缓存与读写放大（2026-11-01）

## 范围与交付边界

基线为 `190cdc0`，沿用第30轮最坏历史fixture和ltt-test的只读VACUUM副本。没有按实体拆表，没有修改OCR/ASR模型、样式或真实数据，没有读取secrets，没有操作4402、listening-4402或fe-claude。构建和完整Playwright只在隔离worktree运行；精确交付SHA、命令退出码、测试摘要及源码SHA256核对见 `~/claude-scratch/round31/final-validation.json`。本文不能替代该文件中的实际全绿记录。

测量环境：Node24.20.0、Linux、AMD EPYC7663/224逻辑核，共享宿主，没有清空OS页缓存。HTTP均使用真实Fastify `inject`，不含网络传输。计时、数据库和完整业务响应仅保存在 `~/claude-scratch/round31/`，没有提交学习数据。40k样本含200材料/30k句、40k作答、3k学习项/错误、1k复习。冷提交额外保留生成器预留的9个空会话，旧新使用相同主状态；热读和回填使用第30轮的40k副本。

## P1：目标证据、版本与生命周期

- `LinguisticAnalyzerPort` 分离 `inspectTarget` 和 `compareAnswer`，保留原 `inspect` 组合结果。领域通过 `TargetEvidenceSource.getMany` 获取证据，不依赖SQLite。默认生产适配器走缓存；内存oracle/旧适配器保留纯领域回退。
- 新增唯一派生表 `target_evidence(blank_id PRIMARY KEY, analyzer_version, signature, evidence_json)`。签名覆盖上下文、目标偏移、期望答案和词性提示；版本常量在领域声明，SHA256在runtime实现。规则或分析器依赖改变时需要递增analyzer_version。坏缓存、签名/版本不符均按缺失重算。
- 缓存保存期望tokens、词性/标签、词元、名词单数/动词原形及词典证据。机会类型由这些证据做廉价纯比较得到，历史投影持久化formTag；不再为机会类型重跑compromise。blank.targetLemma的人工覆盖仍在领域/历史投影应用，不改变分析器输入签名。
- 发布版本的变化图批量预计算所有相关blank，包含从未有成功作答的新blank；history_targets仍只保留原有成功来源目标集合，避免改变历史语义。缺失时批量补齐；同批cache-miss先按句子分组，保证同句标签复用。602个交错输入的回归验证重复句不会被512项LRU提前驱逐。
- 删除blank时同步删派生证据；删除材料/练习由已有主状态删除链触发。逻辑恢复先清空缓存，再由历史重建/按需读取补齐。逻辑备份schemaVersion仍1，缓存表不进入逻辑快照。
- 这份缓存可清空，因为它仅由保留的主状态和确定版本的分析器重建，不是答案、作答或调度的唯一来源。SQL schema本身仍需完整；“可丢弃”不表示可以手工篡改user_version。

新旧分析器49组独立对照，全部字段差异0；仓库另有旧输出字面golden、组合、签名/版本/坏JSON、DEFERRED事务、发布、删除和逻辑恢复回归。

## P2：有界提交响应

审阅练习与复盘消费者后，确认没有使用提交响应里的完整errorGroups。保留契约字段为 `[]`，不改视觉和消费者流程，完整历史由归纳页面读取。提交不再加载整位学习者历史或在响应阶段聚合所有分组。

同一40k主状态，5个独立进程、每次VACUUM新副本、首次业务提交；新版本的派生证据预先填满（使用同一批blank已经实际计算的缓存，逐次读取仍校验签名/版本）。启动、复制和迁移不计入HTTP：

| 指标      |      旧版 |     新版 |     目标 |
| --------- | --------: | -------: | -------: |
| HTTP中位  | 278.59 ms | 80.22 ms |  ≤120 ms |
| HTTP最大  | 293.78 ms | 90.46 ms | 报告实测 |
| 响应bytes | 1,934,092 |    1,448 |   ≤50 KB |

旧版5次：293.78/276.83/272.48/282.56/278.59ms；新版：79.09/89.54/90.46/78.28/80.22ms。全部HTTP200。原始结果 `cold-{before,after}-0..4/result.json`，脚本 `cold-worker.mts`、`make-seed.mts`、`prepare-cold.mts`。恢复出的空缓存不属于这张热缓存冷进程提交表。

## P3：三个慢读

- `/error-groups` 使用已有history索引，避免完整历史图和重新语言归纳。
- `/errors` 的LIMIT/游标下推SQL，时间相同按原数组position保持稳定顺序。只装当页观察/归纳/学习项，相关lexical groups通过内部批量端口取一次。公开ErrorGroupQuery没有新增批量参数。批量键预归一化成Set，避免每组重复扫描/归一化100个键。
- `/stats` 以Map取blank/segment，批量读缓存。它仍装配所选时间范围的主状态，没有额外扩展统计SQL读模型。

旧版数字是同轮40k副本一次基线请求；新版是已热进程、已填缓存，先预热一次再测3次的中位/最大，不能称为严格同口径加速比。

| 路由                | 旧版一次 ms | 新版热态中位 ms |  最大 ms | 目标与结果   |
| ------------------- | ----------: | --------------: | -------: | ------------ |
| `/stats`            |   94,972.86 |        1,824.17 | 2,011.09 | ≤800，未达到 |
| `/error-groups`     |   17,934.91 |          157.42 |   177.84 | ≤800，达到   |
| `/errors?limit=100` |    4,068.28 |           72.50 |    76.54 | ≤300，达到   |

**统计剩余成本**：独立插桩样本总2410.65ms，聚合读取/解码1817.99ms，缓存getMany381.96ms，其余约210.70ms。SQL累计675.51ms/233次，JSON.parse662.96ms/282,780次，二者嵌套在读取/缓存阶段中，不能另加。数据量包含40k attempts、相关blank/segment/归纳等，派生表命中后主要瓶颈已经变成装配和反复解析，未再跑目标NLP。下一步若继续压到800ms，需要独立统计读模型；本轮未扩大成该项实现。

`read-profile.json` / `profile-reads.mts`是剖析，`final-hot40/timings.json`是控制测量。早期errors约341ms，定位到批量key反复归一化后才降至当前值；没有靠重复运行挑选通过结果。

## P4：稳定身份和实际SQL变化

PATCH接受已有句子的ID，同一修订事务按请求ID查询并拒绝重复/外来修订ID；拆分/合并的尚未持久化客户端新ID可用，数据库碰撞校验不依赖全库扫描。保留已存在句子的createdAt和译文身份；原文变化而未显式提交译文时保留内容并标记待复核，界面仅调整该数据状态文案，无样式变动。撤销、拆分、合并仍走原工作流。

| 258句修订操作 | 第30轮                                |                           本轮实际SQL改变行数 | 单次插桩耗时 |
| ------------- | ------------------------------------- | --------------------------------------------: | -----------: |
| 改一个字符    | 1032次delete/insert +2 upsert +1 meta | 4（segment/revision/material/meta），无DELETE |      51.66ms |
| 确认一句      | 同上                                  |                           4（同上），无DELETE |      19.62ms |

全部258个segment ID稳定，译文行保留。追踪脚本 `audit/trace-stable-revision.mts`，最终数据为 `audit/trace-data-4b3b603f-5f7b-49df-b59d-015b935548bd/trace.json`（若需核对，以该目录原始结果的操作/时间为准）。该trace是同第30轮的prepare/run/all/get方法，计SQLite changes，不是净增行数；不是吞吐性能基准。

引用审计覆盖blank、练习版本、attempt、translation、error observation、learning item、history及runtime对齐记录。已有3条alignments共240个cue，0/240能解析到所属修订的句子（只有4个ID能匹配任何修订）；其他已检查的核心引用悬空数0。反复保存换ID是可能原因，但没有历史版本证据证明因果。本轮不修复这些旧记录，现场在 `audit/segment-id-reference-audit.md`。

## P5：40k回填

| 场景           |   第30轮控制 | 本轮控制 | 目标               |
| -------------- | -----------: | -------: | ------------------ |
| 未有目标证据   |      54.912s |  47.431s | 报实际，无冷态时限 |
| 目标证据已填满 | 每次仍重分析 |   3.110s | ≤10s，达到         |

额外插桩：空缓存48.675s，其中28,650次inspectTarget累计44.923s，约**1.568ms/blank的分析器时间**（不是把全部墙钟除以blank冒充分析耗时）；同次后续命中回填3.194s，新增分析调用0。此最坏样本每句上下文不同，跨blank句子标签复用收益有限；相同句子的复用由独立回归覆盖。历史target写语句改为按数据库实例复用prepare。

脚本 `backfill.mts` / `profile-backfill.mts`；控制结果 `backfill40/timings.json`，诊断 `backfill-profile/timings.json`。诊断中的计数为累计值，warm新增调用需做差，不能将累计28,650误读为又调用了一遍。源状态装入、schema升级和ZIP/媒体恢复不在回填区间。

## 正确性与迁移

- API业务载荷比较：两份数据分别导出 `/stats`、`/error-groups`、`/errors`前3页；保留数组顺序，逐字段比较差异均0。随机传输requestId不参与比较，不把它当作领域差异。脚本 `export.mts` / `compare-final.py`，原始before与after-final目录，结果 `comparison-final.json`。
- 历史target独立强制重建比较：2个真实测试项目target及28,650个40k target的lexicalKey/formTag/contextKey差异均0；没有把“启动时沿用旧投影”当成新算法证明。`target-compare/run.mts` / `compare.py` / `target-comparison.json`。
- ltt-test副本真正从v3启动到v4，自动备份生成，迁移约684.55ms。state_rows1490、state_meta1、records59、record_payloads908，四组数量及完整行JSON SHA256前后一致。结果 `migration/result.json`，备份在副本的migration-backups/；没有碰常驻项目。
- 迁移在原有事务/备份/校验机制内，只新增缓存表；故障注入的四阶段均回滚。旧逻辑备份仍能导入并重建所需证据，逻辑快照内容保持一致。
- **旧版程序会拒绝打开v4库**，提示“数据库版本高于当前程序，无法安全打开”。回滚代码需要使用升级前v3备份，不可手动降低PRAGMA版本冒充兼容。缓存不是唯一数据源，所以可以清空后计算，不能以缓存代替主状态备份。

迁移提交 `e022c62` 已在独立worktree做check及6文件20项相关回归；依赖链接使用已有依赖，pnpm默认离线安装注册目录不可写，未绕过沙箱。最终完整验证在另一个隔离worktree，见外置记录。

## 验证与未完成项

- 全量check、Vitest、Python及隔离构建/完整Playwright的最终命令、退出码和交付SHA保留在round31；最终完整Playwright必须无重试全绿后才交付。
- 首次全量Vitest发现导入音频取消时的临时文件竞态：工具被kill后Promise立即reject，调用方删除输出时子进程可能尚未关闭。已在 `c3e30b2` 修复为等待close再拒绝并清理；新增确定性模拟子进程回归，随后全量单测全绿，不依赖重跑碰运气。
- 未达项：40k统计热态仍约1.824秒；空缓存回填约47秒。已有240个对齐cue悬空仅记录，不修复数据。没有声称完成统计SQL读模型、云模型调用或4402部署。

部署时使用最终全绿记录中的完整交付SHA，保持现有本地推理环境，无需安装新模型/依赖；启动前正常保留备份。首次启动自动v3→v4并报告升级前备份；旧数据首次缓存缺失会计算，后续命中复用。4402由Claude负责，本轮没有停止或升级它。

已完成的最终源码验证：

```text
pnpm -s check: exit 0; Domain / Full snapshot / Cross-package source import / Design token boundary: OK
Vitest: Test Files 165 passed (165); Tests 1029 passed | 2 skipped (1031); Duration 19.72s
Python: Ran 69 tests in 5.926s; OK
```

Python使用现有只读本地推理venv，`PYTHONDONTWRITEBYTECODE=1 .../local-inference/bin/python -m unittest discover -s scripts -p 'test_*.py'`。系统python最初缺numpy，换用既有依赖环境后通过，没有安装或更改推理环境。构建和完整Playwright最终结果由外置final-validation.json补充；只有记录的SHA与交付SHA一致、全部退出0才交付。

提交阶段：04c6f9d（有界提交响应）、e022c62（目标证据/schema4）、f6b412e（稳定身份）、d881f41（索引/分页/缓存读）、c3e30b2（验证暴露的取消竞态）；文档另提交。完整行为和未达标项以上述测量为准。

## 最终浏览器回归修正

首轮交付候选a8cde10的隔离构建成功，完整无重试浏览器结果为144通过、1失败（8.0分钟）；原始记录已另存 `final-validation-first-a8cde1038e28.json`。失败是 `transcript-review-keyboard.spec.ts:228` 的未确认拆分提议：首句显式保留原译文后，“有问题”应只有后半句1句，实际2句。

原因是稳定ID的译文写入diff把内容相同的草稿跳过，同时也跳过了其显式复核状态。修正将“译文行是否需要改写”和“显式复核状态”分开：相同译文的明确确认仍清除自动标记；显式待复核在非空译文上保留；后续仅改时间且省略译文/标记时继承既有状态。创建修订行为不变，原e2e断言不改。新增1项领域回归，该文件24项全过；最终提交重新完整运行，结果以final-validation.json的最终SHA和退出码为准。

随后在公开接口复查中实际复现 `GET /error-groups?keys=x` 返回500：仅从公开TypeScript接口移除内部keys并不能去掉运行时HTTP对象的额外字段。修正由history公开读取边界重新构造允许字段，内部批量端口不受影响，新增真实Fastify回归确认该未知参数与旧版一样被忽略并返回200。

为避免继续验证过时提交，b02f57d的浏览器运行在63项通过、0失败时主动中止，记录为 `final-validation-b02f57db-interrupted.json`，不能当作完整通过。最后在修正后的完整SHA上重新构建/全量运行，结果只认最终final-validation.json；首轮失败和这次主动中止均保留，不隐藏也不计作重试通过。
