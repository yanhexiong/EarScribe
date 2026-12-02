# 第38轮：显著的挖空理由与 packages 阶段拆分

基线d458a03；schema仍6。本轮不改Web、受保护的server.ts/derived-readiness.ts/error-handler.ts及重建协议、不读取真实secrets、不调用云服务、不写用户真实目录、不操作4402及其他worktree。根dist未构建，最终构建与全量浏览器只在隔离worktree进行。

## P1：典型值、显著性与约束

- 用材料内有效词建立音节1/2/3+ × 功能词/实词六组。至少20词的组使用实际时长中位数；小组用全材料每音节中位时长乘该词的实际音节数。专门修正3+组混合3/4音节时误用首词音节数的边界；诊断和计算共享逐词基准。分组累加用push，避免重复复制数组。
- compression = clamp((1 − 实际/基准)/0.3)，比值≥1为0；置信度特征在材料置信度中位数处为0，以上也为0。localRate保持本句语速不高于材料中位时为0。此前的有效时间、过期、低置信度排除规则保留。
- `EVIDENCE_REASON_THRESHOLDS_VERSION = cloze-reasons-v2`：读得很快要求比值≤0.7且在同组最低20%；语速快要求材料中位语速×1.2；发音含糊要求置信度<0.6且在材料最低20%。常量旁注明工程依据。最低20%按ceil(N×.2)个观测、值升序并以原文位置打破并列，保证确定性，不把同值全部扩成低尾。
- 连读/词尾易丢是二值事件；词尾去掉s。弱读也为二值，但只有弱读词同时满足显著缩短证据才为1；仅仅是功能词不能证明弱读。首轮审查打回了将功能词身份直接设成弱读的实现，避免31%–36%普遍标记。
- 连续特征可以参与分数而不显示标签；选中候选若没有过阈值的解释，仅显示常用词或较少见。仍按至少一个正向贡献决定证据候选资格，规则补位另保留。每空最多3理由，排序、难度分位数与预算约束保留。model.ts/权重未改。
- P1先补测试，旧实现39通过/5预期失败记录在p1-tests-before.log，再实现。最终定向48项通过；覆盖典型值零点、功能词分组、小样本及混合音节回退、阈值两侧、s不触发和确定性。没有为扩大概率跨度调权重。

## 同三份材料离线验收

使用第37轮同三份文稿、对齐和历史参考时间、20%比例；A/B是独立视频，C是A的短节选。只在scratch副本计算，不重新调用识别模型。候选层为所有合法单词/短语候选，不只是最终选中空。报告脚本与JSON保留在round38。

| 材料 | 候选数 | 读得很快 | 语速快 | 发音含糊 |   连读 |  弱读 | 词尾易丢 |
| ---- | -----: | -------: | -----: | -------: | -----: | ----: | -------: |
| A    |   1567 |   14.74% | 14.04% |    8.74% |  7.02% | 7.53% |   10.91% |
| B    |   1494 |   12.45% | 23.83% |    6.56% |  9.04% | 5.76% |   10.78% |
| C    |     39 |    7.69% | 17.95% |   17.95% | 10.26% | 7.69% |    2.56% |

所有时间类标签候选出现率均≤25%。选中层分布（多标签可重叠）：

| 标签       |   A |   B |   C |
| ---------- | --: | --: | --: |
| 词尾易丢   |  50 |  36 |   0 |
| 词形       |  65 |  64 |   0 |
| 较少见     |  49 |  34 |   1 |
| 常用词     | 128 | 115 |   5 |
| 语速快     |  53 |  85 |   1 |
| 你以前错过 |   3 |   2 |   0 |
| 发音含糊   |  47 |  32 |   2 |
| 读得很快   |  20 |  21 |   0 |
| 易混词     |   3 |   3 |   0 |
| 否定       |   2 |   2 |   0 |
| 连读       |  10 |  19 |   0 |
| 同音词     |  14 |  11 |   1 |

| 材料 | 轻松/适中/挑战平均pMiss | 候选p5/p50/p95       | p95−p5 | 旧组覆盖/Jaccard |  补位 |
| ---- | ----------------------- | -------------------- | -----: | ---------------- | ----: |
| A    | 0.1947/0.2124/0.2286    | 0.1824/0.2059/0.2797 | 0.0973 | 39.47% / 24.36%  | 0/342 |
| B    | 0.1958/0.2136/0.2314    | 0.1824/0.2080/0.2744 | 0.0920 | 36.33% / 21.81%  | 0/320 |
| C    | 0.1907/0.2065/0.2272    | 0.1824/0.1960/0.2692 | 0.0868 | 0.00% / 0.00%    |   0/8 |

三份均为“初始权重过于保守，档位只在排序上分开”。不宣称概率已校准、新方法更好或有学习收益。适中档选中670空，读得很快41、发音含糊81；第37轮为668空中的633和384，分母稍有变化，不是同一组空的逐空实验。

人工抽查见 `~/claude-scratch/round38/cloze-offline-report.md` 的抽查表与JSON `reasonAudit`。从实际选中且显示该标签的空用固定种子抽取；A/B各10个快、10个含糊。C选中8空，没有快、仅2个含糊，因此列全部2个，不从候选补齐。表列词、原句、实际/基准ms、分组或回退、比值、置信度及材料中位数。

盲测种子仍360202611；每份每种方法5题，共30题，`round38/blind-test/sheet.json`不含答案来源，`key.json`单独保存。候选/选中列表、重合率和逐空理由均在同目录JSON及离线报告；不提交学习记录。

## P2：函数拆分

AST口径：TypeScript函数/方法及嵌套有body的回调，含首尾行；排除测试；扫描domain/runtime/materials/providers/storage/contracts的src。脚本`round38/measure.mjs`和前后JSON保留。原15个>150行函数全部拆开，最终0个；不是通过排除工厂或回调降低统计。

| 原函数                   | 之前 | 之后入口 |
| ------------------------ | ---: | -------: |
| createMineruOcrProvider  |  358 |        6 |
| planShelfExport          |  278 |       49 |
| mergeLocalSubtitleFrames |  273 |       15 |
| createEnglishCtcAligner  |  268 |        9 |
| cleanLocalSubtitleFrames |  230 |       95 |
| alignWithTimedTranscript |  229 |       71 |
| validate                 |  214 |       31 |
| planAlignmentRepairs     |  198 |       25 |
| analyzeErrorForm         |  193 |       77 |
| selectClozeCandidates    |  182 |       18 |
| submitAttemptInState     |  165 |      148 |
| mergePass                |  162 |       62 |
| processTextDocument      |  160 |      144 |
| resultFromEcho           |  156 |       45 |
| collectChildOutput       |  151 |      111 |

最终最长15个：

| 函数                           | 文件                                                    | 行数 |
| ------------------------------ | ------------------------------------------------------- | ---: |
| readableHtmlBlocks             | packages/materials/src/text-parser.ts                   |  150 |
| submitAttemptInState           | packages/domain/src/application.ts                      |  148 |
| previewSubtitleOcr             | packages/runtime/src/subtitle-ocr.ts                    |  148 |
| ensureEnglishCtcModel          | packages/materials/src/english-ctc.ts                   |  144 |
| processTextDocument            | packages/materials/src/text-processing.ts               |  144 |
| loadAggregateState             | packages/storage/src/state-scope.ts                     |  144 |
| supplementSubtitleObservations | packages/materials/src/subtitle-observation-sampling.ts |  137 |
| generateRuleClozes             | packages/materials/src/cloze.ts                         |  136 |
| parse                          | packages/materials/src/text-parser.ts                   |  133 |
| importVideoAudio               | packages/runtime/src/video-import.ts                    |  132 |
| classifySingleTokenError       | packages/domain/src/error-analysis.ts                   |  131 |
| featureValues                  | packages/materials/src/cloze-selection/features.ts      |  128 |
| downloadLocalSpeechModel       | packages/runtime/src/local-model-download.ts            |  122 |
| trimOffCentreCaptionText       | packages/materials/src/subtitle-caption-axis.ts         |  119 |
| deriveStats                    | packages/domain/src/statistics.ts                       |  117 |

- 导出分选择、分组、分片；备份分归档、记录、资产验证，保留取消与发布作用域；对齐修复按修订/cue/未匹配文本计算并乐观应用。MinerU由实例上下文持有连接与上传/轮询阶段，旧checkpoint和错误文本保留。
- CTC保留共享准备promise、emissions缓存、回退与取消；时间戳对齐按上下文投影词/句子；字幕清洗按证据决策、视觉共识及稳定折叠拆开；去重共享词对上下文，保留分支优先级。强制对齐输出映射为纯阶段，进度解析移出，进程的获取/取消/超时/清理仍同域。
- 领域分类与纯outcome评分分别拆出，事务/收据/历史/会话推进顺序不变；文本处理只拆预检；旧规则挖空按类型化上下文拆候选收集和预算选择。删除旧未使用的sourceToTimedReverse和事件循环别名，不改既有测试断言。
- 回归先补3项：对齐修复计划后发生并发修改不能覆盖、超限上传不得发请求、ASR时间戳保留原文偏移/裁剪偏移且略过坏时间。其他目标已有取消/清理/续跑/错误/约束等回归，定向先跑再拆。P1行为测试单独修改，未拿P2重构来改断言。
- 静态表/schema不计为函数：cloze的STOP_WORDS和词性小集合、CTC固定模型元数据、备份Manifest/输入schema、OCR DTO及限额保持声明。本轮未发现超过150行的静态表或大型schema变量需要拆；`data-declarations.mjs`扫描50行以上对象/数组/zod声明，唯一65行result是运行时构造对象，并非静态表，未以数据名义豁免函数。

## 验证、交付边界

每笔提交独立check+完整单测证据为round38/commit-verification.json，最终check/完整单测/Python为root-final-checks.json；准确交付commit的隔离build/无重试完整Playwright及源码SHA256见final-validation.json。只有准确SHA全绿才交付；失败保留并在修复后的最终提交重新全量验证。根dist开工前后SHA256、大小、mtime另核对。

无需前端改接口或新增字段，沿用selection.reasons；未校准pMiss不要显示为真实错答率。无schema升级及新增Python依赖，4402由Claude部署。不会触碰用户secrets；本轮也未运行真实OCR/ASR。后续是否调整权重必须等待用户盲测。
