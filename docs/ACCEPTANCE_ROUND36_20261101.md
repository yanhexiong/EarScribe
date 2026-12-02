# 第36轮：音频证据挖空后端与导入导出阶段拆分

本轮基线为 `37b147a`，包含 Claude 已合入的校对页布局。新选择器可选，默认仍为旧规则；未改前端、schema（仍为6）、OCR/ASR模型或503协议。构建只在隔离worktree进行，未操作4402、`listening-4402`、`fe-claude`或用户真实数据目录，未读取真实secrets，云端调用0次。

## P1：接口与纯函数

- `packages/materials/src/cloze-selection/` 包含静态表、`candidates`、`features`、`model`、`select`、`reasons` 和类型。复用 `cloze.ts` 的分词、分句、说话人/专名排除；没有第二套英文分词正则，也没有I/O、在线训练或个人偏置。
- 静态弱读、约减、同音、最小对立与否定表为本项目整理，头部注明仓库未声明代码许可、未复制外部词表。词频只使用已有Wordninja 2万词排名及其既有MIT声明。
- A为词级音频线索，B为三档词频窗口和词形，C为正确/错误计数及半衰期遗忘初值。缺失特征不填假值；缺失组按设计重新分配模式权重。`cloze-selection-v1` 的工程系数有逐项注释，最终分数与理由共用同一组logit贡献，`pMiss = sigmoid(b + Σ contribution)`，没有校准准确率承诺。
- 选择按三档概率区间，区间内离中心最近优先，不够按离区间边界最近补齐；位置打破平局。约束覆盖隐藏词预算、`maxBlanks`、每句上限、相邻词冲突和每词至多两次；短语整体占一个空，但按实际词数计入预算和重复计数。默认每句上限为该句词数除以5向上取整，至少1，可由纯函数输入覆盖。
- `POST /api/v1/materials/:id/generate` 的 `selector` 默认`rules`，`difficulty` 默认`medium`；任务编辑同样校验。`useAI + evidence` 创建/编辑均400中文提示，直接进入队列的旧式非法任务也会失败，且不调用生成器。AI原路径不变。
- 每个空可选 `selection: { model, pMiss, reasons, features }`。共享契约、候选校验、领域创建、SQLite JSON边界、逻辑备份恢复均处理该字段；旧空不补字段。完整旧空与新空备份恢复逐字段相等，不只是比较selection。
- worker 的 `generation/evidence-cloze-input.ts` 负责I/O：对当前句子范围、cue归属、过期标记、文本偏移、当前/持久时间区间作校验，重定位词偏移；对齐和历史计数来自同一个读事务。SQL只返回当前候选词形/完整短语的作答计数及最后时间，不在Node里装配完整Attempt历史。短语错误不自动算作每个组成词都错。
- 新方法全篇选择，再映射回句子相对偏移；旧规则仍逐句执行，默认生成设置不变。`generatedOutput` 和原 `clozeOptions` checkpoint 续跑不丢selection。

性能独立测量脚本及JSON位于 `~/claude-scratch/round36/`：

| fixture                          | 完整词级时间数 | 选中空数 | 选择耗时 |     门槛 |
| -------------------------------- | -------------: | -------: | -------: | -------: |
| 250句重复文本                    |           3500 |       28 | 350.9 ms | ≤1000 ms |
| 从视频A句子扩到250句的较丰富文本 |           4137 |      500 | 644.3 ms | ≤1000 ms |

计时前准备完整构造的`aligned`词级fixture；不是把真实`needs_review`状态改成已确认。这是选择算法计算量测试，不证明时间戳或预测概率精度。完整单测的186文件并行曾测得墙钟2187 ms、线程CPU2460 ms；单测打印双时钟，采用5秒CPU/10秒墙钟的负载余量，独立脚本另行断言1秒目标。没有靠重跑原失败断言交付。

## 离线报告与盲测：实测范围和限制

数据库从 `ltt-test` 只读打开后 `VACUUM INTO round36/data/listening.sqlite`，只复制media/documents。A和片段的当前修订对齐在副本重算，分别56.677秒、3.015秒；另一个初始静音编辑副本对齐3.342秒，但最终报告用独立视频B替换它。

B原来没有文稿。只从scratch的已有缓存复制small.en模型，核对哈希并只读使用已有推理环境，走产品内本地ASR+CTC完整流程：590.640秒音频耗时156.775秒，得到245句、1599词，保持待校对、未发布、没有自动确认。证据：`prepare-b-results.json`。

**离线音频A组验收未完全完成。** 三份材料有真实音频、当前修订及新生成的词级对齐，但本地推理的词全部仍为`needs_review`；现有产品没有逐词确认入口。本轮严格执行“全部待校对不能出现听力理由”，不擅自升级状态。因此真实报告和盲测验证的是B+C降级，A组由有效/过期/混合状态的单元和worker测试覆盖，不能宣称三份真实材料的音频理由已验证，也不能宣称新方法更有效。

对照脚本将相同句子按换行连接，直接调用现有`generateRuleClozes`和新纯选择器，不越过文稿确认门槛在B草稿上生成练习。两种算法输入比例均20%，报告列出实际隐藏词数；这不是旧规则逐句任务的输出计数基准。三份材料来自两条独立视频：完整A、独立B、A的本地节选。B是自动转写稿，不是人工参照稿。

| 材料                       | 旧/新空数 | 完全相同偏移的交集 | 交集/旧组 | Jaccard | 轻松/适中/挑战平均pMiss |
| -------------------------- | --------: | -----------------: | --------: | ------: | ----------------------- |
| A：HomeView/HomePod mini 2 | 337 / 343 |                175 |    51.93% |  34.65% | .2166 / .2103 / .2086   |
| B：AMD BC-250              | 311 / 320 |                144 |    46.30% |  29.57% | .2200 / .2163 / .2139   |
| C：A的28.5–39.25秒节选     |     8 / 8 |                  4 |    50.00% |  33.33% | .2061 / .1960 / .2006   |

- 新组理由总计：常用词246、词形237、较少见107、你以前错过7；听力标签0。理由可多标签，不是互斥计数。
- 有158个基线/补位候选理由为空，没有编造听力或历史标签。当前降级数据中，适中/挑战档区间内候选为0，全部由区间外补足；三档未形成有效的难度分离，平均pMiss也不保证递增。这是未校准初值与缺少A组证据的实际限制，阶段二之前要决定无证据补位候选的说明/筛除规则，不能据此开启默认替换。
- `round36/cloze-offline-report.md` 逐项并排列出句子、目标、概率和理由；原始数据在 `cloze-offline-results.json`，复现脚本为`prepare-offline.mts`、`prepare-b.mts`、`gather-b.mts`、`offline-report.mts`。
- `round36/blind-test/sheet.json`：30题，按材料分层，每份旧/新各5题，LCG＋Fisher–Yates，固定种子`360202611`。每题只有id、材料id、有效起止时间和挖空后的句子，没有答案或方法来源。`key.json` 单独保存答案和来源；不要在盲测前打开报告或key。用户尚未标注，未出值得练比例。

## P2：阶段拆分与语义验证

资源仍由取得它们的作用域释放：导出外层持有取消定时器和scratch目录，ZIP发布失败删除目标文件；本地导入的音频和视频各自在自己的`finally`释放临时文件；URL外层持有租约监视；文档OCR外层持有取消监视。OCR取消保留用于重试的上传原件，成功提取并持久化结果checkpoint后才删除，未把源文件误当临时文件清理。

| 原函数                  | 拆前 |                拆后入口 | 最大相关阶段                                                        |
| ----------------------- | ---: | ----------------------: | ------------------------------------------------------------------- |
| runUrlImport            |  273 | runUrlImportWorkflow 27 | commitUrlMaterial 120                                               |
| libraryExport           |  231 |                      68 | 音频、翻译、文档、打包各自独立模块                                  |
| importOcr               |  213 |                      20 | prepareOcrImportSource / runOcrExtraction / commitOcrResult，均≤150 |
| importLocal             |  173 |                      31 | runLocalImportWorkflow 69，音频临时文件阶段独立                     |
| commitProcessedRevision |  164 |                     116 | rebaseProcessedDraft独立，仍在原写事务中调用                        |

新增文件均小于600行。既有错误文本、checkpoint键、步骤键/标签/单位、取消频率和续跑策略不变，没有更换模型或调用真实MinerU。

回归覆盖的实际范围：

| 范围                                                                      | 证据                                                                                                                                       |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| URL取消、成功/重用、来源规则、配套文稿                                    | `url-import.test.ts`；新增取消断言先于提取提交。URL工作流没有progress steps或checkpoint；中文stage字符串原样迁移，未新增逐个分支标签快照。 |
| 导出取消与清理、音频/文档/打包、翻译顺序                                  | `runner.test.ts`；取消清理测试先于拆分提交。                                                                                               |
| 文档OCR配置/私网错误、提交未知、checkpoint重放、不重复PUT、上传清理与取消 | `ocr-import.test.ts`既有回归，全部使用模拟服务。                                                                                           |
| 本地导入取消、幂等重试、视频缓存清理                                      | `local-import.test.ts`既有回归；拆后另加prepare-video/封装标签/秒单位断言，独立提交。                                                      |
| 修订处理的解析失败续跑、原子回滚、挖空映射                                | `process-material.test.ts`既有回归。                                                                                                       |

真实文件导入对照在`round36/imports/`：冻结`37b147a`和最终重构代码分别导入同一3秒生成WAV、生成MP4＋SRT，以及本地HTTP提供的HTML。实际经过ffprobe/ffmpeg和持久化；URL安全校验的公网DNS/URL由注入的fixture适配器转向127.0.0.1服务，没有外网请求。比较修订原文、转写/校对文本、句子偏移/时间/对齐状态、材料和来源证据，排除随机实体id、运行id和创建时间。`fixturesMatch=true`，`canonicalDifferenceCount=0`；不声称两次随机id相同。不是OCR/ASR准确率对比，也没有运行视频OCR。

最终worker最长10个函数（AST含首尾行，包含嵌套回调，排除测试）：

| 函数                         | 行数 |
| ---------------------------- | ---: |
| prepareSubtitleKeyframes     |  145 |
| runSubtitleOcrPipeline       |  138 |
| reprocessMaterial            |  129 |
| commitUrlMaterial            |  120 |
| commitProcessedRevision      |  116 |
| collectCaptionObservations   |  110 |
| translateSegments            |  109 |
| transcribeWithLocalResources |  108 |
| recognizeSubtitleFrames      |  107 |
| processOcrFrameBatch         |  105 |

超过150行的worker生产函数为0。统计脚本仍为`scripts/measure-worker-functions.mjs`，前后JSON和五个目标函数记录保存在scratch。

## 验证、交接和部署

每笔代码/测试提交的暂存树分别在隔离快照跑`pnpm -s check`和完整`pnpm -s test`，`round36/commit-verification.json`关联提交SHA、tree及日志。当前代码完整单测原文：`Test Files 187 passed (187)`、`Tests 1159 passed | 2 skipped (1161)`；Python预验收为`Ran 69 tests`、`OK`。check覆盖domain、全库快照、跨包src引用和设计变量四项边界。

本文与状态/交接文档作为独立收尾提交，暂存树再跑根目录check、完整单测和Python。**最终交付HEAD**随后在独立worktree执行`pnpm build && pnpm exec playwright test`，不开重试，并核对根目录与镜像全部跟踪源码SHA256。实际最终SHA、退出码和全量Playwright摘要写入`~/claude-scratch/round36/final-validation.json`，只有同一最终提交全部退出0才交付；最终回复提供实际结果，不用中间结果冒充最终全绿。根dist前后哈希/mtime另存JSON核对。

前端交接为FE-48：两项生成输入、理由显示，以及保存/跨修订重建空时透传未变化目标的selection；现有前端重建空对象会省略这个新字段，本轮按分工没有改。还需要决定词级证据如何人工确认，以及空理由的补位候选如何展示/处理。没有实现盲测页面。

部署本轮最终提交，正常重启server/worker即可。schema仍为6，不需要新迁移、模型下载或Python依赖更新；默认仍是rules。不要在前端阶段二、真实词级确认和盲测完成之前替换默认选择器。4402的升级由Claude负责；本轮未运行任何4402启停命令。
