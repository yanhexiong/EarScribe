# 第40轮验收：自动渐进挖空与每日讲义（2026-11-02）

## 范围与实现

基线e582304。本轮只改后端、共享契约、后端测试及文档；不改Web/e2e、不改schema、不读取真实secrets、不调用云服务。4402及他方worktree不动，根dist不构建。验收文件名沿用任务指定的20261101，执行日期为2026-11-02。

### P1 自动渐进等级

- 纯函数foldClozeLearningLevel按completedAt/sessionId排序，折叠全部已完成会话，只截断返回history为最近200条。初始0.30；n<3不更新，w=min(1,n/10)，错误率在[.15,.25]内不更新，其他情况delta=clamp(.6*w*(.2-miss),-.08,.08)，level钳在[.05,.95]。step=round(level*9)+1。
- 常量集中在domain/cloze-learning-level.ts，版本cloze-level-80pct-adapted-v1。80%是用户基于Wilson等2019年85%规则指定的保守目标；.6、.08、最少3空和10空满权重是本轮指定的工程规则，不是论文拟合结果。初始.30对应旧easy窗口中心。
- SQL从statistics_attempt_outcomes和有索引的会话/作答/改判关联中读取首次结果，不整类解码attempts。跳过/错误为未答对；部分改判按blank合并并用gradeAnswer判分，原始正确不能被之后练习擦掉，原始错误取该空最新改判结果。未完成会话、复习、其他学习者不计入。basis.updatedAt是最后完成会话的completedAt。
- 等级本身不持久化，算法改动立即按新逻辑重放，因此没有需要额外失效的等级缓存。复用已有statistics投影的指纹、后台重建和readiness；读事务中保证证据一致。未就绪返回与统计相同的HTTP200/no-store和data:null/rebuilding。没有新增表、DDL或可变等级状态。
- GET /api/v1/learning/cloze-level返回{level,step,basis:{sessions,blanks,updatedAt},history:[{completedAt,sessionId,exerciseTitle,blanks,miss,levelBefore,levelAfter}]}。
- difficulty增加auto，新请求默认auto，selector仍默认rules。evidence任务开始时读取等级并checkpoint automaticClozeLevel；续跑复用，generatedOutput短路不变。生成设置保存{selector:'evidence',difficulty:'auto',level,levelBasis:{sessions,blanks}}。显式easy/medium/hard保留原窗口，不读取等级。
- auto窗口按本材料候选排序分位[level-.15,level+.15]取值，并钳至[.05,.95]。权重未改，尚未用个人作答校准pMiss，不能把它描述为已验证错答率。挖空比例仍由用户控制。统计源重建时不以假冷启动等级生成，任务会显示整理状态对应的失败原因，可待整理完成重试。

合成历史（完整输入/输出见round40/trajectory.ts、level-trajectory.json）：

| 会话 | 空数 | miss | level前 | level后 |
| ---- | ---- | ---- | ------- | ------- |
| 1    | 2    | 0%   | 0.30    | 0.30    |
| 2    | 10   | 0%   | 0.30    | 0.38    |
| 3    | 10   | 20%  | 0.38    | 0.38    |
| 4    | 5    | 0%   | 0.38    | 0.44    |
| 5    | 10   | 100% | 0.44    | 0.36    |
| 6    | 10   | 10%  | 0.36    | 0.42    |
| 7    | 20   | 15%  | 0.42    | 0.42    |

### P2 每日讲义

- split新增{kind:'daily',minutesPerDay,crossSections}，crossSections默认true。整单元复用ShelfEntryView.estimatedMinutes，来源就是每日计划estimateUnitMinutes；按目录顺序贪心装入，不按请求ID顺序。超预算单元用原句间时长拆法，根据整单元估时换算音频预算；单句不可再拆时给warning。部分单元的切分不是按逐句错误数重新校准的预算。
- 无练习、按原文纳入的单元没有计划估时，保留原文导出并给warning。daily只安排新内容，启用复习安排时warnings说明每日计划还含复习时间。plan.defaults.minutesPerDay取当前dailyMinutes；每个day带有序sectionPaths，旧sectionPath保留。DTO新增字段可选以兼容旧客户端/夹具，服务端始终输出defaults与daily的sectionPaths。
- document.layout新增sentences/passage，默认sentences；旧存储选项缺字段时解码补默认。passage在单元变化、停顿>=1500ms或满8句时换段；手册译文在整段英文后合并成中文段。与translation.layout:'columns'同时使用返回400中文原因。答案仍逐句。
- DOCX：Heading1部分、Heading2章节路径、Heading3单元，三个样式有outlineLvl0/1/2；Title不占大纲层级。静态目录按第N天和覆盖路径列出。正文空号全篇连续，答案附录在末尾用同样的部分/章节分组。PAGE域通过完整footer文件、content-type、关系和sectPr引用接入。
- 单测解包XML检查层级顺序、精确连续空号与答案编号、1499/1500ms边界、8句段落、中文段位置与PAGE关系；服务端测试覆盖默认值、倒序entryIds、单章节公共路径、按天边界、超长句warning及400。真实JobRunner导出测试检查ZIP中的docx、音频名和答案位置。
- 审查修复：公共路径比较增加长度上限，避免同一路径越界后undefined相等导致死循环；同名单元按entryId区分，目录顺序由后端保证。

### 人工检查样例

round40/sample/daily-passage-appendix.docx、daily-passage-appendix.txt、daily-passage-appendix.zip、plan.json。隔离合成WAV与三份手工句子/译文通过真实JobRunner导出，不是LTT或云识别结果。第1天覆盖两章/两个单元，第2天一个单元；三个空编号1–3，答案集中末尾。文本转储以#/##/###保留层级，ZIP音频为audio/01-第 1 天.mp3和audio/02-第 2 天.mp3。生成脚本及实际dataDir见round40/generate-sample.ts、sample-two-days.log。

## 验证与交付索引

每笔提交都用准确staged tree导出隔离候选，独立check+完整单测通过后提交，证据round40/commit-verification.json。最终根check、完整单测、Python测试由root-final-checks.json记录；最终准确SHA在隔离worktree执行build与无重试全量Playwright，结果、日志和根/镜像SHA256比对放final-validation.json，只有overallExitCode=0才交付。未修改e2e断言；若契约导致其失败，按要求先询问用户。

后端非测试代码的AST统计（server、worker、六个packages）见functions-after.json，函数均<=150行。根dist前后SHA/大小/mtime核对见root-dist-comparison.json。不需schema升级或新依赖。前端配合详见FE-51，尚未在本轮实现其新界面。
