# 第44轮：英文原文净化与草稿自动保存后端

基线1782a63。不修改Web/e2e，不读真实secrets、不写真实数据目录，不操作4402；无数据库schema变化。接口、示例与前端操作见FE-54。

## A 统一英文原文净化

canonical `hasChinese` / `splitSourceChinese`从@listening/contracts导出，保留原Web规则：Han及相邻CJK/全角标点为中文片段，英文独立弯引号、破折号、省略号不移除。domain normalizer在修订创建、初始原文和更新关口执行：SRT/VTT/ASS、OCR/API OCR合并结果、ASR、粘贴/导入文本最终均经过它。非英文材料不改，元数据不作为英文句子处理；rawText等原始诊断不清除原始双语证据。

- 有空译文：中文片段移入译文，标待校对。已有人工译文：不覆盖，保留sourceCleanupEvidence。纯中文行仅在唯一最佳时间重叠的英文行上附译文，否则移除并留证据，不创建英文句子。
- sourceCleanupEvidence包括原片段、动作、来源/目标序号和可用ID、时间，持久化进修订/逻辑备份，不是可丢弃缓存。重复保存去重。
- OCR文本阶段补齐漏传的独立第二行译文；translationSource可选，字幕候选不覆盖已有人工译文。API/local OCR统一使用cue→revision路径。
- 补上此前不存在的ASS/SSA解析与上传/任务/来源格式校验，支持Events Format/Dialogue、centisecond时间、样式覆盖、换行及文本中的逗号。
- 测试包括用户四个例子、双语字幕、OCR帧合并、ASR修订、重叠/冲突/缺少重叠、显式空译文、中文材料与元数据、关闭重开和备份恢复。ASS/SSA实际multipart上传路由各一项通过。
- ASR返回非英文而目标材料为英文时，在修订保存前拒绝并给中文原因；中文材料转写仍可用，无模型/参数改变。

## B 自动保存

POST /revisions/:id/autosave，工作草稿也接受PATCH同路径。请求expectedVersion/correctedText/segments，返回revision、segmentIdMap、forked。

- ready或被任意练习引用的修订不可直接改写，第一次分叉一个未引用工作草稿；返回旧→新句子ID映射。以后使用返回的工作草稿ID/version，保留同一修订和已有句子ID。重复请求旧基线返回409和workingRevisionId/currentVersion，不能覆盖新草稿。
- 前端不能每次自动保存都重定位练习；重定位留给显式保存。旧练习、作答和历史继续指向原修订，不无条件失效或删空；用户下一轮编辑已关联练习的草稿时再分叉一次。
- 普通PATCH省略status/定位/确认/排除/元数据字段时保留原值；显式值照常应用。自动播放padding与听力建议只有文本/边界未改时才继承；上下文改变会使旧建议失效，词级对齐转为过期证据，定位确认状态仍保留客户端语义。外来ID和重复ID拒绝，源中文字纯中文行被移除属于明确记录的删除例外。
- 首次分叉复制词级对齐证据并映射ID；修改文字/时间或删除的cue标为过期，未改的cue保留。普通PATCH和autosave均在同一事务内更新相应证据；后续偏移变化会调整词/文本偏移，历史证据不静默丢弃。没有对齐记录时不额外写记录。
- 不排队后台任务，不触发主动识别/发布/练习重建。正常版本号、修订/材料更新时间和相关行写入保留，这是并发控制及恢复草稿所需。

### 300句测量

最终脚本round44/measure-revision-patch.mjs，结果patch-2f745dc9-db7f-47de-9b87-6a4515fd6508/result.json及同目录SQL trace。全为scratch合成数据，无媒体/密钥/既有对齐记录。

| 操作                                | 时长                            | SQL写入/变更                          |
| ----------------------------------- | ------------------------------- | ------------------------------------- |
| ready→工作草稿，首次保存            | 61.65 ms                        | 首次创建300句，前次同结构trace为303行 |
| 后续9次普通PATCH，300句中改一句时间 | 中位24.23 ms；最大/P95 42.00 ms | 每次中位4次写入、4行变更              |

4行为一个segment、revision、material和state_meta；不会删除重插300个segment。该测量未覆盖含大块对齐记录的最坏场景，不能当作所有材料的延迟上界。此前一次测量首笔81.32ms、后续中位18.54ms/最大45.94ms，同为4行。

## 验证

- 每笔提交的精确暂存树均在round44/checkpoints下独立pnpm -s check，证据为对应*-verification.json。
- 根check通过；全量单测217文件、1350通过/2跳过；Python69通过。AST无超过150行的后端生产函数。
- 正式pnpm -s build和全量Playwright仅在round44/validation隔离worktree运行。源码SHA、准确提交、退出码和日志见round44/final-validation.json；最终浏览器结果以该文件为准。
- 本轮未跑真实OCR/ASR或云API，不声称已实现前端防抖保存；Claude仍需按FE-54接线并替换Web本地语言规则的导入。

首次全量Playwright为164通过/1失败：listening-review期望拖动时间后旧自动padding与建议失效，无条件继承违反该语义。后端增加上下文一致性判断及单元回归（无需改e2e），然后重跑完整构建和全量浏览器测试；首次失败日志保留playwright-before-acoustic-fix.log，最终结果见final-validation.json。
