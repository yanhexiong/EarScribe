# 第41轮验收：每日装箱与句末换段（2026-11-02）

基线c40e036。本轮修改仅限runtime导出代码、后端单测和文档，不改Web/e2e/schema/难度算法，不改unit/section/duration行为。两个luna_worker分别实现P1/P2，主代理逐行审查并独立提交验证。

## P1 每日余量

minimumDailyRemainderRatio=.25：下一个单元放不进余量时，若余量至少全天25%，从该日开始按原有句间时长预算切开；不足25%先换天。依据为本轮指定的“避免很短尾巴挂当天”，不是经验拟合。已能整单元放入时保持整块。长单元最后一日继续保留余量，后续单元可接着装入。crossSections=false仍由原分组边界强制换天；其他拆分方法原路径不变。

5项定向测试覆盖C1+A55、低于25%、恰好25%且下一个单元小于全天预算、后续短单元接入、章节强制边界、无丢失/重复及unit路径；原有section/duration和daily回归由完整单测覆盖。

## P2 片段与句末

passageSoftFragmentCount=8、passageHardFragmentCount=16，构成一组软/硬阈值：到8片段后等句末；严格按“超过16”解释，连续无句末时最多累计17片段后强制换段。依据分别是原有段落阅读长度和本轮指定的防无限延长上限。1.5秒停顿阈值不变，只在前片段以句末标点结束时生效。句末识别支持.?!…及尾随闭合引号/括号，检查原文而非挖空后的文本；单元/章节边界仍强制分段。

11项定向测试覆盖8片段不完整则继续、下一句末再分、16不强制/17后强制、半句长停顿不分、完整句后长停顿、引号/括号及单元强制分段；原有XML回归按新规则更新正文段数，空号/答案/标题/页脚断言保持。

## 同一份真实材料的副本样例

只读DatabaseSync打开~/claude-scratch/ltt-test/listening.sqlite，用VACUUM INTO复制至round41/data/listening.sqlite。未读取或复制secrets，未写4402数据，未操作部署目录。副本读取2026-11-02 03:55:38Z的“真实导出验证 · 按天”记录，沿用同一书架与options（daily20、passage、appendix），重跑规划和DOCX生成；本轮样例不重新编码音频。

- 输出：~/claude-scratch/round41/sample/daily-passage-appendix.docx、daily-passage-appendix.txt。文本以#/##/###保留标题层级。
- comparison.json：旧结果4天，首日只有C；新结果3天，首日C+A开头。按原单元estimatedMinutes和实际片段音频占比分摊，三日估计19.8168、18.9441、17.2391分钟。这是计划用时估计，不是音频时长。
- passage-audit.json：解析实际DOCX正文并逐段匹配挖空文本，共16段；12处按句末开始、1处源起点、1处单元边界、2处换天。没有超过16片段的强制分段，没有违背指定标点规则的额外半句换段。
- **源文本限制**：C本来就是半句节选；第2天仍以“which is cool, but…”开头，它之前的源片段已经以句号结尾。按本轮的标点规则应允许该边界，不能据此保证语法上每段都是完整句子。本轮不改源稿、语法判断或日界线策略，不宣称该处已修成完整句。人工核对请查看文本转储和audit的previousEnd/start。
- 脚本export-sample.ts、audit-passages.ts及运行日志在round41外置目录，未提交学习材料或副本。

## 验证索引

每笔提交使用准确staged tree导出隔离候选，独立check+完整单测通过后提交；逐笔证据round41/commit-verification.json。最终根check/全量单测/Python由root-final-checks.json记录，最终准确SHA在隔离worktree构建并运行无重试全量Playwright；结果和根/镜像源码SHA256对照在final-validation.json。只有overallExitCode=0才交付。

后端非测试函数AST统计见functions-after.json，均<=150行。根dist的哈希/大小/mtime前后核对在root-dist-comparison.json。不需schema、依赖或前端接口升级。
