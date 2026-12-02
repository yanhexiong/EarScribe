# 英语听写与复习系统：技术实现计划

> 文档类型：技术设计与实施计划。
> 状态：首版已按此计划实现；具体适配器、运行方法和验证范围见 [实施与验证记录](IMPLEMENTATION_STATUS.md) 与 [迁移契约](PORTABILITY.md)。
> 规划日期：2026-09-28；链接导入、OCR、通用挖空与媒体导入验证补充：2026-09-29。
> 对应需求：[需求规划](PLAN.md)。需求编号以该文档为准。

## 1. 实现目标与约束

实现本机运行的个人 Web，覆盖需求计划中的 P0–P4。优先完成无需 AI 的听写与复习，再增加精选来源和自动加工。

- 前后端以 TypeScript 为主，便于后续桌面版复用。
- 数据和媒体保存在本机，浏览器不作为唯一持久化位置。
- 判分按错空计数；开发重点是错误形式识别、原因确认和与历史作答的关联归纳。
- 云端模型通过服务适配器调用，文字与语音配置分离。
- 通用文字解析与音频文字对齐各有独立端口，使用统一且有版本的输入输出契约。
- 优先复用成熟公开工具和算法；领域特有规则与公开工具适配分离，替换技术栈必须通过同一套行为样本。
- 原始材料、发布后的练习和学习历史能够追溯。
- 首版单用户、单台主机、单任务处理进程，不引入分布式队列。
- 本文定义实施基线；依赖实际版本在首次实现时锁定，并记录于锁文件及运行环境配置。

## 2. 架构与代码组织

### 2.1 技术选型

| 部分 | 选型 | 职责 |
| --- | --- | --- |
| Web | React、TypeScript、Vite | 页面、音频控制、键盘交互、学习流程 |
| 本地 HTTP 服务 | Node.js、Fastify | API、静态资源、音频范围请求、配置和业务逻辑 |
| 数据库 | SQLite、Node.js 内置 SQLite 适配器、版本化数据结构 | 材料、学习记录、调度和任务状态；依赖 UnitOfWork 端口以支持替换 |
| 媒体处理 | FFmpeg / ffprobe | 格式转换、媒体检测、`silencedetect` 音量区间分析和按需截取 |
| 任务执行 | 独立 Node.js worker | 来源导入、转写、匹配、挖空、可选错词总结和导出；阶段化持久化测量进度 |
| 复习调度 | ts-fsrs | 卡片状态转换与下次复习时间 |
| 输入校验 | Zod | API 输入、模型输出和备份清单校验 |
| 测试 | Vitest、Playwright | 领域逻辑、服务集成、浏览器关键流程 |
| 工作区 | pnpm workspace | 依赖管理和统一运行入口 |
| 网页正文 | Mozilla Readability 0.6.0、jsdom 30.1.1、Cheerio | 通用文章提取与用户 CSS 选择规则 |
| 文字解析 | Intl.Segmenter、subtitle、Cheerio、PDF.js、JSZip | 分句、字幕、HTML、PDF 与 EPUB，统一由解析注册表调用 |
| OCR | MinerU v4 HTTP API | URL 或签名文件上传任务、轮询、ZIP/Markdown 解析 |
| 视频导入 | yt-dlp 2026.08.19、FFmpeg / ffprobe | 支持来源的音轨与字幕获取、转码和媒体检查 |
| 文字差异与词形 | jsdiff、fastest-levenshtein、compromise | 公开差异算法、编辑距离、英文词类和词形分析 |

```mermaid
flowchart TD
    W[浏览器 React 界面] --> A[本地 Fastify 服务]
    A --> D[(SQLite)]
    A --> F[本地媒体与附件]
    A --> J[持久化加工任务]
    J --> R[独立 worker]
    R --> D
    R --> F
    R --> S[精选来源适配器]
    S --> T[TextParserPort 通用文字解析]
    T --> L[AudioTextAlignerPort 音文对齐]
    L --> P
    R --> P[文字与语音服务适配器]
    R --> M[FFmpeg]
```

### 2.2 代码目录

```text
apps/
  web/                 # 浏览器界面
  server/              # HTTP 服务与本地运行入口
  worker/              # 持久化任务执行
packages/
  domain/              # 错空计数、错误归纳、统计与调度规则
  contracts/           # API 类型、校验规则、导出格式
  storage/             # SQLite 事务和快照持久化
  runtime/             # 依赖组合、媒体管理、任务与备份
  materials/           # 独立文字解析注册表、音文对齐端口与适配器、挖空
  sources/             # ELLLO、British Council 适配器
  providers/           # 文字模型、转写与文档 OCR 服务适配器
tests/
  fixtures/            # 可分发的固定样本及来源解析样本
  e2e/                 # 浏览器流程测试
```

代码仓库不存放用户数据或密钥。运行数据写入操作系统的用户应用数据目录；开发时允许通过 `LISTENING_DATA_DIR` 指定独立目录。

## 3. 数据模型与版本原则

### 3.1 主要实体

| 实体 | 核心内容 | 约束 |
| --- | --- | --- |
| Learner | 默认学习者、兴趣、偏好、时区 | 首版自动建立一个身份 |
| Material | 标题、来源、系列、章节、朗读者、版本、使用范围 | 对应逻辑材料，不直接覆盖历史文本 |
| MediaAsset | 相对路径、内容哈希、时长、格式 | 媒体不可原地替换，使用新资源 ID |
| TranscriptRevision | 原始文字、转写草稿、校对文本、父版本、来源 | 记录文本类型与修订关系 |
| Segment | 所属文本版本、文字、原媒体起止时间、定位状态 | 起止时间以原媒体为基准 |
| Exercise | 材料版本、所选片段、挖空模式、生成参数、状态 | 发布后不可原地修改 |
| Blank | 片段、字符范围、原文答案、接受变体、可选词义 | 所有空格来自连续原文，范围不能重叠 |
| StudySession | 学习者、练习版本、草稿输入、当前位置、状态 | 显式开始新一轮学习才建立新会话 |
| Attempt | 会话、片段、每空输入、isCorrect、wrongBlankCount、是否首次提交 | 提交后不可覆盖；订正追加保存 |
| LearningEvent | 重播、变速、跳过、提交后回看等事件 | 不设提示事件，不参与错空加权 |
| LearningItem | 目标词或短语、语境、观察记录、收藏状态 | 同语境去重；跨语境通过词条与错误类型关联 |
| ErrorObservation | 首次作答的错空、标准与实际输入、差异位置、语境、有效状态 | 每个首次错空一条；听写与复习来源分别记录 |
| ErrorAnalysis | 错误形式、词条候选、原因、证据、规则或模型版本、确认状态 | 自动建议与用户确认分开，修订可追溯 |
| ErrorGroup | 学习者、按词条或错误类型的分组定义、归纳版本 | 通过证据记录聚合，不能代替原始作答或卡片状态 |
| ReviewCard | 学习者、学习项、题型、FSRS 状态、dueAt、暂停状态 | 同一学习项和题型只建一张有效卡 |
| ReviewAttempt | 卡片、卡片版本、首次输入、客观结果、建议等级 | 一轮复习的答案与评级确认分开保存 |
| ReviewEvent | 原始结果、最终等级、前后卡片状态、发生时间 | 调度与事件在同一事务提交 |
| AudioRegionReport | mediaId、版本、探测参数、绝对毫秒范围、类型与播放策略 | SQLite `audioRegions` 按 mediaId 保存；`silence` / `narration` / `manual` 可设 `skip` / `keep`；不改变媒体字节或校准时间 |
| TaskRecord / TaskRunRecord | 任务类型、可编辑输入版本、当前状态、检查点、事件和每次运行的输入快照/错误/时间 | 抽象状态机与存储无关；累计 attempts 与当前处理周期 runAttempt 分开 |
| SourceCandidate | 来源 ID、标题、链接、元信息、刷新时间 | 按来源和来源条目 ID 去重 |

标识符使用稳定 ID；数据库时间统一使用 UTC，展示和到期日期按学习者时区转换。媒体使用数据库 ID 访问，不把任意文件路径暴露为 API 参数。

### 3.2 文本与练习版本

- 字符范围采用 JavaScript 的 UTF-16 字符偏移，附带文本版本 ID；编辑文本后重新计算。
- 原始文字和转写输出作为证据保留，规范化只用于匹配和判分。
- 草稿可编辑；发布时冻结片段、文字、空格、答案和媒体引用。
- 修改已发布材料时，派生新文本版本和新练习，不重写旧版本。
- 学习记录、错词语境与复习卡引用具体版本，避免答案变化后历史失真。
- 已被历史记录引用的资源采用归档方式保留；首版不提供级联清空历史的材料删除功能。
- 对材料勘误引起的无效记录保存排除标记，不删除原始事件；受影响卡片暂停，修正版通过新学习项重新建卡。

### 3.3 去重与一致性

- 练习提交和复习提交都要求客户端生成 `submissionId`，数据库建立唯一约束。
- 重复的相同提交返回已经保存的结果；同一 ID 对应不同内容时返回冲突。
- 同一会话、同一片段只允许一个首次提交；同一 ReviewAttempt 只允许一个调度事件。复习评级校验卡片版本，旧标签页不得再次推进已经更新的卡片。
- 学习项以“学习者 + 文本版本 + 片段 + 目标字符范围”去重，跨语境仅在展示层汇总。
- ErrorObservation 以首次作答 ID 和空格 ID 唯一标识；标签与分组成员允许多对多，但汇总错空数时始终按观察 ID 去重。
- 音频哈希与加工参数用于复用已完成结果；不同模型或参数的结果不能误当作同一版本。
- SQLite 启用外键、WAL 和合理的 busy timeout；所有关键更新使用短事务，不在数据库事务内等待网络。

## 4. 听写、判分与进度保存

对应需求：L-01、L-02、L-03、L-06。

### 4.1 播放控制

- 使用 HTMLAudioElement，服务端支持音频字节范围请求。
- 起止时间统一引用原媒体；转写时截取的子音频必须加回原始偏移。
- 长静音由 FFmpeg `silencedetect` 在已存原音频上扫描。默认阈值为 -40 dB、最短 3000 ms、padding 200 ms；内部静音区间向内保留边界，媒体开头/结尾的静音保持 0/duration 边界。扫描只写 `AudioRegionReport`，不裁剪或重编码源媒体；若保留边界后区间为空，则不自动跳过。
- `AudioRegion` 以 `startMs/endMs` 保存原媒体绝对毫秒，类型为 `silence`、`narration`、`manual`，操作为 `skip` 或 `keep`。连续单元和未指定显式 cue 的复习播放按策略跳过；明确点击句/cue、编辑器试听和“完整原音频”绕过策略。`keep` 覆盖重叠的 `skip`。旁白由人工标记，学习时不自动播放；编辑器文字片段另行控制是否排除听写。
- 静音算法只读音量，不从字幕缺失、ASR 缺失、文本未对齐或句子差异推断空白，也不做旁白/开场白语义识别。未命中的音频始终可从完整原音频播放。
- 当前句循环按片段时间执行，默认允许向前和向后各扩展约 0.2 秒，可在编辑器调整。
- 通过播放事件和轻量定时检查定位当前句，在结束边界暂停或回到循环起点。
- 播放范围以可听清完整目标内容为验收依据，不承诺浏览器采样级切换精度。
- 默认 1.0 倍速；保存用户速度偏好，浏览器支持时保持音高。
- 当前句与输入焦点分别管理，播放不能强行抢走正在填写的焦点。

### 4.2 键盘与提交后反馈

- `Tab / Shift+Tab` 保持可访问的焦点顺序，`Enter` 提交当前句。
- `Alt+P` 默认播放或暂停，`Alt+R` 默认重播当前句；允许在设置中修改。
- 输入法 composition 期间不触发提交和快捷键，短语中的空格保持正常输入。
- 输入框关闭自动纠错和拼写建议；不显示首字母、词义、字母数或提前揭晓入口；按用户要求仅返回隐藏词数。
- 标准答案、词义和归纳只在当前句提交后显示；想放弃当前句时提交空白或明确跳过。
- 重播、变速和跳过可记录，但不改变每个错空的计数权重。

### 4.3 判分规则

实现纯函数 `gradeAnswer(input, canonicalAnswer, acceptedVariants)`：

1. Unicode NFC 规范化，统一弯引号、直引号和大小写。
2. 去掉首尾空白，连续空白折叠为一个空格。
3. 去掉答案外围无关的句末标点；保留内部撇号、连字符和单词边界。
4. 与标准答案及显式配置的变体比较。
5. 返回 `isCorrect`；句子结果中的 `wrongBlankCount` 为所有不正确空格的数量。

近似拼写、同义词或词形变化不自动判对。每个错误、已提交空白或明确跳过的空格都只计 1 个错误；短语空内错多个词也只计 1 个。差异分析和原因归纳在提交后单独进行，不改变计数，也不设置部分得分或错误权重。

### 4.4 草稿与提交

- 输入变更后约 500 毫秒防抖保存，切句和提交时立即保存；播放位置最多每 5 秒保存一次。
- 已确认保存的状态以服务端为准。浏览器使用 IndexedDB 保存尚未确认的草稿，服务暂时不可用时重连补交。
- 草稿更新带版本号，旧标签页发生冲突时保留两份草稿供选择，避免静默覆盖。
- 每个会话每个片段的首次提交固定保存，后续提交作为订正。
- 当前句全部空白时要求明确选择“跳过”；部分空白在提交时作为未答处理。
- 服务端在一个事务中保存作答、更新会话并登记错误观察与学习项。确定性归纳可立即计算；可选模型总结异步运行，不阻塞提交结果。

### 4.5 统计口径

- 首要结果为 `wrongBlankCount / submittedBlankCount`，同时提供未填数量；未填已计入错空，不能再累加一次。
- 计数以每个会话的首次提交为准；订正不新增错误或独立答对，重复练习通过新会话单独标识。
- 未提交的空格不进入计数；材料勘误标记无效的记录排除。
- 一个错空关联多个形式或原因时，分类数量可重叠，整体数量按原始错空 ID 去重。
- 新语境、重复练习和复习分别统计；FSRS 评级和主观原因不改变客观错空数。
- 学习时长仅累积有效播放或有近期输入活动的时间，作为辅助信息。

## 5. 错词归纳、历史关联与复习

对应需求：L-04、L-05、L-06。

### 5.1 原始记录与两层分析

每次首次错空创建 ErrorObservation，引用不可变的输入、答案、原句、音频和作答时间；后续分类调整写入 ErrorAnalysis，不能改写原始证据。

分析保持两个独立字段：

- `formTags`：可从文字差异及语境判断的错误形式，如 `noun_plural_omission`、`verb_inflection`、`spelling_difference`、`wrong_word`、`phrase_omission`、`unanswered`、`undetermined`。
- `causeTags`：用户确认的原因，如 `unknown_word_or_sense`、`known_but_unheard`、`spelling_not_mastered`、`grammar_not_noticed_or_mastered`、`typing_slip`、`uncertain`。

形式和原因允许多标签；每个标签保存来源 `rule / model / user`、待确认或已确认状态、对应证据。模型可以建议原因，不能自动写入用户确认字段。历史出现过的原因也不直接复制到新记录。

### 5.2 自动识别错误形式

先对标准答案与输入做单词序列对齐，再对不匹配词做字符差异和词形关系检查。规则分析只产生归纳标签，不回写判分。

| 情况 | 处理 |
| --- | --- |
| 空白或跳过 | 标注未作答，原因保持待确认 |
| 名词复数与单数存在可靠关系，原句用法明确 | 标注复数形式遗漏，例如 `dogs → dog`；不直接推断漏听词尾 |
| 动词或其他词形关系明确 | 标注具体词形差异，避免把所有缺少 `s` 的情况当成名词复数 |
| 字符增删、替换或换位且不像合法词形差异 | 标注拼写差异候选，例如 `because → becuase`；是否手误由用户确认 |
| 两个合法词、同音词或多种关系都合理 | 保留错词或多种候选，不仅凭编辑距离认定拼写问题 |
| 短语部分遗漏或替换 | 定位错词范围，可有多个形式标签；整空依然只计 1 个错误 |

基础分析通过 compromise 获取词类和词形信息，通过 jsdiff 与 fastest-levenshtein 取得差异证据；自有规则仅把证据映射为学习场景中的分类。词类或关系无法可靠判定时使用 `undetermined`，可由用户确认，或用可选文字模型补充候选。不得承诺仅凭字符串准确诊断听辨机制。

### 5.3 与历史作答关联

建立两种可查询分组：

1. **词条组**：标准词或短语的规范化形式；已验证的词形关系可连接同一 lemma，同时保留具体词形与原句。关系不明或同形异义时保持分开并允许用户修正。
2. **错误类型组**：跨词汇聚合相同形式，如名词复数遗漏；确认后的学习原因提供另一组筛选维度。

每次归纳检索本学习者的同词、相关词形与同类型历史记录，结果包含：本次与历史证据 ID、首次和最近发生时间、出现次数、涉及词与语境、本次是否再次出现以及后续独立答对记录。

- 基于全部相关首次作答查询历史，不能只读错词表；正确作答是判断变化的必要证据。
- 以标准答案的可识别特征建立作答机会：例如名词复数问题的分母只含确实要求名词复数的首次作答，不能用全部空格作分母。
- 分母的特征从标准答案及语境独立识别，正确和错误作答使用同一规则；无法识别的机会标注未知并说明覆盖范围。
- 新语境、相同语境再练、正式复习分开显示，订正不算独立成功。同轮重复提交以幂等 ID 去重。
- 原始事件为唯一事实来源；统计按需查询，缓存必须带数据版本，可在分类修订、材料无效或恢复备份后重建。
- 多标签、多个分组不导致错空计数重复；跨语境归纳不合并 FSRS 卡片状态。

### 5.4 原因确认与结果页

提交后先显示错空数与差异，再显示每条错误的形式建议及相关历史。只对未确定的学习原因提供简短确认：不认识、认识但没听出、拼写没掌握、词形没注意或没掌握、手误、暂不清楚；允许跳过并以后补充。

同一条记录可同时保留“漏复数”和“认识但没听出来”。用户纠正形式、词条关系或原因时保留修订来源，重新计算相关分组。确认原因不会改变已经给出的错空数，也不会自动代表词汇已掌握。

复盘摘要优先展示：本次新增问题、同词反复错误、跨词共性错误和后续改善证据。每个结论都能展开到原句、作答和音频，次数由数据库计算。

可选 AI 按完成的听写轮次批量总结，输入本次错误及已检索的相关历史，输出结构化候选和证据 ID。不得编造历史、修改次数、覆盖用户标签或把未知原因写成事实。无 API 或调用失败时，规则标签、历史分组和模板摘要继续可用。

### 5.5 从薄弱项进入复习

- 首次提交错误、空白或跳过时登记薄弱项；主动收藏也可登记。
- 同一语境复用学习项和卡片，不同语境可各自建卡并在归纳中关联。
- 首次建立复习卡时使用 ts-fsrs 的新卡状态并进入待学队列，不把刚看过答案当作已经记住。
- 普通听写追加历史观察；正式复习提交才推进 FSRS 调度。复习的首次错误和独立答对也进入归纳，但标记为复习来源。
- 归纳结果供筛选和分组回听使用；首版不自动改写调度算法。所有组均能返回原句与音频。

### 5.6 复习流程

默认卡片类型为 `audio_cloze`：播放带上下文的原句，隐藏目标片段，填写后展示答案和词义。

等级建议：

| 实际行为 | 建议等级 |
| --- | --- |
| 首次错误、空白或跳过 | Again / 忘记 |
| 首次答对但用户认为困难 | Hard / 困难，由用户选择 |
| 首次答对 | Good / 记住 |
| 用户明确认为非常熟悉 | Easy / 轻松，由用户选择 |

等级确认后调用 FSRS，在同一事务中写入 ReviewEvent 和新的 ReviewCard 状态。保存建议等级与最终等级，便于解释调度结果。

材料处理与复习共用句子切分策略：先按完整句尾划分，只有本次 `MaterialProcessingOptions.maxSentenceWords`（默认 25 词）超限且启用逗号细分时才在逗号处择点分组。选项快照随任务保存，并关联输出材料修订；复习按所引用修订使用同一策略。内部使用原文 UTF-16 范围，公开响应只含挖空文本、隐藏词数和播放时间，不返回答案范围；只有首尾边界词与真实毫秒时间匹配时才用词时间。单一 cue 可沿用片段已有范围，其余缺证据的边界使用 `unavailable`，不按字数插值。

原文校对创建子版本时，可沿父版本复用同材料、相同段序、逐字相同正文及相同音频区间的词级对齐。段间空行变化只改变全局偏移，按该段起点差重定位词记录；正文或时间改变时不沿用旧时间。此查询不会修改历史作答、练习版本或词级证据。每张复习卡重新绑定媒体元数据，避免同一音频多张卡连续复习时进度条失效；播放边界使用原生媒体时钟和逐帧检查。

- 使用锁定版本库的默认参数，记录调度器版本和参数版本。
- 每批默认 20 张，按到期时间排序；未完成卡片继续保留。
- 词义卡片视图只用于查阅，不创建第二套自动调度。
- 复习作答中不提供提示，答案与词义在提交后展示；提交后揭晓答案不改变本轮客观结果。
- 当前轮展示答案后允许订正，但不再次推进同一轮调度。
- 测试通过注入时钟模拟跨天，不依赖真实等待。

## 6. 材料处理与来源适配

对应需求：M-01 至 M-08、G-01、G-03。

### 6.1 统一入口

三类输入最终转成同一份材料草稿：

1. 上传音频，粘贴文字或上传 TXT、SRT、VTT、HTML、PDF、EPUB；扫描 PDF、图片和支持的 Office 文档可显式发起 OCR。
2. 从精选来源条目或网页/音频/视频链接获取媒体和正文资源。
3. 将文字送入 TextParserPort；链接型文章使用网页正文提取器，随后与音频一起进入统一材料与对齐流程。

本地解析任务使用共享文件白名单：音频 MP3/M4A/WAV/OGG/FLAC/AAC/OPUS；视频 MP4/WEBM/MOV/MKV/AVI；字幕 SRT/VTT；文档 TXT/HTML/HTM/PDF/EPUB。音视频单文件上限 256 MB，字幕/文档 50 MB，粘贴文字上限 2 Mi 字符。MinerU 文档格式通过独立 OCR 入口校验，不把扫描 PDF 当作普通文本解析成功。

默认只转写用户选中的片段。媒体入库后先用 ffprobe 检查时长与格式，再按需求生成可播放或可上传的衍生文件。

### 6.2 来源适配器

定义 `SourceAdapter` 的三个能力：

- `discover(filters, cursor)`：返回候选条目和分页信息。
- `inspect(sourceItemId)`：返回来源、音频、原文、章节和难度元信息。
- `import(sourceItemId)`：将可用资源转成统一材料输入。

来源适配器负责定位与获取正文资源、来源元信息及音频链接。正文格式解析统一委托通用解析器；例如 British Council 的配套 PDF 与用户上传的 PDF 使用同一个适配器。

首版实现 `elllo` 与 `british_council_podcasts`，优先读取页面已经提供的音频地址和文字，不引入需要运行浏览器的通用抓取系统。

- 目录结果本地缓存，用户手动刷新。
- 原文和音频必须来自同一来源条目的配套资源。
- 来源出现登录限制、无法读取媒体或结构变化时，任务失败并给出手动导入路径。
- 只接受已支持来源的页面地址及其明确关联媒体；请求跟随重定向时重新检查目标，禁止访问本机和私有网络地址。
- 下载设置超时、大小上限和内容类型检查，具体上限集中配置。
- 使用保存的页面样本测试解析，另做真实来源联调；手动导入成功不能代替适配器验收。

精选来源目录与课程结构由 `WebPageParserPort` 和 `source-rules.json` profile 处理；普通文章默认由 Mozilla Readability 在 jsdom DOM 中提取，用户指定 CSS 规则时改由 Cheerio 选择器提取。`ConfiguredSourceAdapter` 负责精选来源下载与转换，保留旧适配器名称作为兼容入口。普通文章选择器由数据目录的 `parser-rules.json` 管理。两类配置互不混用。详见 [规则配置与验证](SOURCE_RULES.md)。

精选来源中的公开 SoundCloud 播放器以及独立链接导入均使用固定版本 yt-dlp 适配器；音频下载仍经过公网地址、类型、时限与大小检查。链接导入支持 `auto/web/audio/video` 类型、网页正文预览、规则选择以及单独的 audio/transcript URL；自动识别覆盖常见 YouTube / Bilibili 主机和已支持的音频扩展名，其余链接按网页处理，用户也可显式选择视频类型。音频和视频链接直接提交导入任务，不提供媒体下载前预览。视频导入尝试获取所选语言可用的人工或自动 VTT/SRT 字幕，缺少字幕时只导入音频并标记后续转写需求。yt-dlp 对平台支持、站点策略和网络连通性不作保证。网页解析、媒体提取、正文解析和音文对齐各自独立。

普通文章响应 HTML 默认由 Mozilla Readability 0.6.0 在 jsdom 30.1.1 DOM 上提取；CSS 规则使用 Cheerio 声明式选择器。前端规则库管理单独的 `parser-rules.json`：内置项可启停、复制或恢复默认，自定义项可增改删并使用 `expectedVersion` 防止旧版本覆盖，支持 JSON 导入/导出；完整备份带此规则文件。精选来源的 `source-rules.json` 是另一种 profile 配置，不等同于文章选择器规则。两种配置都不执行用户脚本；首版没有在线规则商城或任意插件执行环境。访问外部站点始终经过公网地址、HTTPS 和下载限额校验。

### 6.3 获取文字与时间位置

#### 通用文字解析契约

定义 `TextParserPort.parse(input): Promise<ParsedDocument>`，由格式注册表选择适配器：

- 输入：原始文本或文件字节、明确格式或 MIME/文件名、语言、来源标识，以及可选正文选择范围。
- 输出：`schemaVersion`、解析器与版本、规范化正文、章节、段落、句子、来源定位、已有字幕时间和结构化 warnings。
- 文字范围统一为 UTF-16 半开区间，绑定文档版本；来源定位保留格式可提供的页码、章节路径或字幕条目。换行等规范化记录清楚，不声称清洗后位置等同原文件字节位置。
- 使用 `Intl.Segmenter` 分句、`subtitle` 解析字幕、Mozilla Readability 与 jsdom 提取普通网页正文、Cheerio 读取声明式 CSS 规则 HTML、PDF.js 提取文本层、JSZip 读取 EPUB 的容器与 spine 顺序；格式私有对象不能泄漏到下游。
- 网页文章默认由 Readability 从响应 HTML 提取；jsdom 提供 DOM，但不执行页面脚本。动态渲染正文不保证可得，未提取到内容时可预览并指定 CSS 规则或改用上传/粘贴。
- 原始内容保留。扫描件 PDF、PNG/JPEG/WebP、DOCX/PPTX 可从独立 OCR 入口提交给 MinerU v4；URL 与本地文件使用不同协议，OCR Markdown 结果再经通用 parser 生成待校对材料。无密钥时明确要求配置，不把 OCR 当成语音转写或 TextParserPort 的隐式调用。
- 文档结构可以降级：没有可靠章节标题时返回默认章节，没有可靠阅读顺序时标记需要校对。

#### 开头文字清洗与材料处理选项

`TextProcessingConfig` 保存于 SQLite `textProcessing/config`，包含 `schemaVersion`、单调递增 `version` 和最多 100 条声明式开头清洗规则。规则匹配类型为字面前缀、开头若干行或说话人标题；匹配范围登记为 `SegmentMetadata`，保留文字和 UTF-16 偏移，并标记为 `excludedFromExercises`。它与网页 CSS `parser-rules.json`、精选来源 `source-rules.json` 分离。句子切分和静音检测参数不再由全局规则界面编辑；为兼容旧数据/API，原配置里的相关字段仍保留，旧任务或尚无版本设置的材料以其为默认值。

`MaterialProcessingOptions` 用于一次材料处理，含 `splitOnCommas`、`maxSentenceWords` 和可选 `audio` 静音检测参数。材料编辑器在提交对齐、文字处理或音频分析前设置它；API 校验后将完整快照写入任务输入和运行历史。任务输出的新修订记录本次文字策略，音频分析报告保留本次检测策略。任务重启时可以修改这些参数并开始新周期；旧运行仍保留原输入快照。

所有导入适配器先解析并应用清洗规则，但不进行依赖音频时间的细分；SRT/VTT 原有字幕片段及粗时间继续保留。对齐或重新处理时，`processTextDocument` 使用现有 `compromise` 识别句尾、`Intl.Segmenter` 统计词数，在元数据、排除片段及明确段落边界之间恢复连续正文，先识别完整句，再为超长句选择逗号分界；用于句界判断的软换行规范化不能改变保存的原文。新片段时间来自匹配字符边界的真实词级记录，完整合并可使用原片段可信首尾范围，不能按句长插值。草稿挖空按原文绝对范围映射到新段；合并跨越多个旧段时仍保留被选段与挖空对应关系。历史发布版本不改写。

材料详情工作区的生成表单默认展开状态由有效 `ExerciseVersion.status` 推导；`draft`、`needs_review`、`ready` 均代表已有练习，`archived` 不计入。用户可手动展开再次生成，数据刷新与路由返回重新以服务端状态建立默认视图。任务队列仅筛选当前材料的相关处理任务，运行期间轮询、展示具体阶段并禁止重复生成；失败状态不冒充生成成功。原文列表与可靠时间范围在同一工作区保持可访问，辅助导入和音频工具位于后部。

发现页以标签隔离精选来源、链接导入、本地上传、文档 OCR 与解析规则；来源目录只在精选来源标签下渲染。规则库先显示网页提取规则列表；开头清洗与编写帮助为独立折叠区，清洗区支持 URL 深链直接展开。Provider 仍由设置页管理，后台处理任务仍由任务页管理。

材料编辑器中句子列表默认折叠并可展开，提供上一句/下一句导航，播放时同步突出当前句。音频时间轴以 30 秒为默认窗口，支持 15／30／60 秒与全长；短录音默认全长，并根据容器宽度保持秒数不变。播放驱动的选句单独标记，避免触发用户选句的暂停/跳转逻辑；没有可靠时间或排除的片段不自动跟随。人工挖空以 Intl.Segmenter 的 UTF-16 词范围逐词点选，多个词默认各成一空，连续且仅以空白相隔的词可显式合并为短语；原文与重复词的具体出现位置保持不变。Alt+↑／Alt+↓ 支持句间导航；文字稿转听力选项在任务提交前配置并绑定该次处理输入。

材料编辑器的 `process_text` 任务使用本次 `MaterialProcessingOptions` 清洗和切分，不调用文字模型、OCR 或 ASR，尽量复用同版本文本的词级时间。任务生成新的材料修订并保存策略，不修改已发布练习、历史答卷或订正。已有短语挖空范围作为保护范围；若新边界穿过该范围，保留完整挖空片段并返回警告。`GET /text-processing` 读取开头清洗规则，`PUT /text-processing` 需携带 `expectedVersion` 并在冲突时返回 409，`POST /text-processing/preview` 只预览、不保存。

#### 材料阶段、删除与网络配置

`GET /materials` 返回 `MaterialListItem`，在原 Material 字段外附派生 `workflow`（stage、revisionStatus、exerciseVersionCount、hasAudio、unalignedSegmentCount）；不把页面步骤存成材料状态。当前修订尚未明确确认或不满足音文前提时为 transcript；满足前提且 ready 后，无挖空方案为 cloze，有对应当前修订的方案才为 overview。显式选择历史方案时按该方案引用的修订判定。步骤、版本、练习及具体片段由 URL 标识；编辑器跳到总览前保存草稿，发布保持显式操作。文字微调使用 jsdiff `diffWordsWithSpace` 映射未改动的答案范围（UTF-16 偏移），改动答案本身或接入词缀时撤销该空；保存成功同步 revision/exercise/segment URL，内部切阶段不触发覆盖草稿的重载。写入成功而后续读取失败时，当前保存周期复用已写修订，重试不重复创建版本。

`previewMaterialDeletion`/`deleteMaterial` 为共享应用端口，使用 `archivedAt` 实现从活跃材料中删除。Runtime 在同一事务取消对应活跃任务并使租约失效，保留媒体及学习历史。预览包含练习、会话、错词、书架与计划计数；重复删除返回同一时间戳。写入和任务重启路径拒绝已删除材料。

挖空工作区由 `ClozeMethodWorkspace` 展示两张同级标签页，`clozeTab` URL 参数记录选中的方式。两个 panel 保持挂载，只有当前 panel 可见，以保留词选择等局部状态；标签键盘操作支持 roving tabindex、左右方向键及 Home/End。自动挖空通过既有 Task API 返回 jobId，编辑页以 `generationTask` 跟踪任务，运行中显示真实 stage。`succeeded` 和 `needs_review` 均根据 output.exerciseVersionId 读取已保存的练习，再同步 exercise/revision 到当前编辑页；结果加载后清除任务参数，防止后续手动编辑被旧任务结果覆盖。预览与手动页共用 blanks/segments 状态，空数来自实际 blanks；生成前保存已有手工草稿，生成过程保留在第二阶段，进入总览为独立操作。`clozeView=preview|edit` 区分第二阶段的完整结果视图和操作视图；生成成功、保存手动草稿后切换 preview，结果独立放在页面主区域，操作表单保持挂载但 hidden，视口和焦点定位到预览开头，并避开固定顶栏。逐句微调设置 edit/manual/segment，保存回 preview；重新生成或改用 AI 打开 edit/automatic，只有明确点击生成才创建任务。`POST /exercises/:id/discard` 通过领域接口及 expectedVersion 将未发布草稿归档，保留 blanks 与材料证据，拒绝已发布版本；成功后前端清除 exercise/generationTask 和本地挖空，刷新不会重新选中已放弃方案。顶栏统一注册 Ctrl/Cmd + ,，`ApiSettingsLink` 在新标签页打开 `/settings#models`；模型设置加载后滚动到对应分区，编辑器恢复焦点时只更新 provider 可用状态，不重新载入草稿或覆盖生成比例。

总览以用户选中的 `exercise` 版本为生成目标，回到总览时保留该参数。主操作复用 `publishExerciseVersion` 的事务语义：校验原文、媒体、时间与挖空，再发布引用的原文和练习，不重新执行 ASR 或挖空；失败不产生半发布结果。前端读取目标练习及其精确文稿修订，展示中文缺项和定位链接，成功刷新版本状态并提供开始听写入口。

`PreviewDialog` 使用原生 `<dialog>` 的模态焦点与 Escape 行为，固定窗口高度、内部滚动并恢复触发按钮焦点。原文和时间预览放入 `MaterialWorkbench` 弹窗，挖空预览与微调由 `ExerciseReviewDialog` 复用 `WordClozePicker` 和既有练习 API 实现。草稿使用版本校验更新，已发布版本保存新草稿；弹窗保存后更新父页面选中方案及摘要。其他方案、任务与音频区间通过折叠区按需展开。

定位修复入口携带 `review=alignment` 及当前 exercise/revision/segment。共享 `alignmentIssue` 给总览和编辑页返回同一缺项诊断；专用视图收起导入、解析和普通原文列表，只呈现待处理句及其波形。`alignmentContextRange` 从当前及相邻时间生成只读回听窗口，`AudioAlignmentEditor` 复核模式禁用播放跟随选句和普通连续切句，保护当前校对目标；附近窗口不触发时间写入。单句确认复用 `saveRevision`，只将目标有效区间标记 manual，创建新原文修订并映射现有草稿空，随后按保存结果选择下一待处理句。已发布练习仍派生新草稿，保存失败留在当前句。

第一阶段顶部的“AI 音频转文字”复用 `alignOrTranscribe(true)` 和现有整段转写任务，显式传递 `transcribe: true`，无文稿和已有文稿均可使用；按钮显示当前 speech 模型并链接配置。与它并列展示“自动对齐音频与原文（本地算法）”，显式传递 `transcribe: false`，缺少原文时禁用，不隐式切换到 ASR；两个入口在普通校对和集中校对均可见。导入 / 清洗 / 分句参数放在同一个 disclosure 中。普通句子列表与待定位校对视图共用局部识别和相邻句合并控件；普通列表从“AI 重识别”选中该句并定位到“当前句校对”，无需 `review=alignment`。局部任务执行中保留选句，暂停播放跟随选句，避免结果丢到其他句。

整段 ASR 使用 `planTranscriptionChunks` 与 `mergeTranscriptionChunks`。先复用 FFmpeg `silencedetect` 检测短停顿（默认 350 ms、-35 dB、不内缩），输出临时起止区间；现有长静音播放策略和最小时长校验独立保留。核心块目标 110 秒，在目标前 15 秒内优先选最近停顿中点，边界两侧各补最多 5 秒上下文，实际请求不超过 120 秒；最后能容纳的尾段直接合并。无停顿或检测失败时仍保留重叠上下文。

合并文字使用已安装 JsDiff 的 Myers 序列对齐，对重叠范围对应的前后词窗口寻找可靠公共片段，在其内部衔接并采用后块的续句标点；不以换行拼接独立识别结果。至少 4 个连续共同词才作为边界证据，不能匹配时保留两边文字并报告对应秒数供校对。词级时间戳恢复到原音频偏移，并按词的时间中点分配到不重叠核心区间；不按文本长度伪造时间。合并正文进入通用解析器，显式整段重识别不能继续沿用已有 `parsed` 正文。任务记录分块规划和合并阶段，检查点键包含策略版本、媒体哈希、模型及准确分块范围，避免复用旧固定切块结果。新规划在同一任务重试时复用。

公开工具依据：[FFmpeg silencedetect](https://ffmpeg.org/ffmpeg-filters.html#silencedetect) 用于声学停顿；上下文重叠参考 [Hugging Face ASR chunking](https://huggingface.co/blog/asr-chunking) 的 stride 思路。这里通过通用语音 API 返回的文字做衔接，不声称能获得 CTC logits 或使用该实现的解码器。

局部转写由 `TranscriptRecognition` 调用 `POST /materials/:id/transcription-preview`，携带修订 ID、连续源句 ID 和毫秒范围，提交 `transcribe_excerpt` 任务。worker 复用 FFmpeg 裁剪及 `SpeechProvider.transcribe`，输出候选文本和模型名；不更新材料或练习。任务复用现有状态、停止、错误和参数编辑重启，校验所选范围在音频内且最多 120 秒。检查点候选仅在材料、修订、句子和范围均匹配时复用。界面先预览，显式采用后通过现有 jsdiff 范围映射调整挖空，保存仍走原文修订和练习重绑定。合并相邻句时保留源句 ID 供裁剪校验，并平移下一句的挖空偏移；全部答案被改写时保留旧版本练习并独立保存新文稿，完成校对后再重新选词，避免创建无空练习或阻碍文稿保存。

局部转写通过 runner 的共享进度方法记录 `validate-excerpt`、`clip-excerpt`、`speech-transcription`、`save-candidate`，状态和阶段结果持久化在任务中。模型等待阶段使用运行状态和耗时，不估算百分比；完成和失败复用 runner 的终态收尾。独立任务页、材料队列和局部识别面板复用 `TaskProgressPanel`；独立队列每 2.4 秒刷新并避免重叠读取，材料队列完成一次读取后间隔 5 秒刷新，空队列仍检查新任务。`?task=` 指定的任务置顶，整段转写按 `input.transcribe` 显示明确名称。读取任务设 15 秒超时；局部读取失败后间隔 1.5 秒重试，404 则提示重新提交。整段和局部提交均显示提交中状态，15 秒未响应时提示检查队列，不自动重复提交模型任务。




下载代理由独立 `network.json` 保存，公开 API 只返回空密码与 authConfigured 状态，版本校验阻止旧页面覆盖配置。使用 Undici 的公开 HTTP(S)/SOCKS5 代理实现和 yt-dlp 的代理环境配置贯穿视频信息、字幕、音轨及工具安装下载；代理验证与目标公网校验分开，模型服务不使用此下载配置。备份不打包 network.json，诊断不保留代理凭据。

文档任务沿用兼容的 `ocr_import` 类型，新增 `parseMode: auto|ocr|vlm`；auto/缺省沿用已存 provider.model，ocr 对应 MinerU model_version=pipeline，vlm 对应 model_version=vlm。is_ocr 继续为 true，表示执行文字识别；模式记录在任务和解析结果元信息中。链接导入预览使用现有网页解析器或 yt-dlp 元信息，自定义标题优先，空标题留给 worker 按实际内容确定。

#### 音频文字对齐契约

定义 `AudioTextAlignerPort.align(input): AlignmentResult`，输入为 ParsedDocument、音频标识/时长/截取偏移，以及可选已有时间戳的转写证据。

结果包含文档版本、音频标识、算法与版本、句子或词的原文范围及音频范围、匹配状态、置信依据、未匹配文字和额外音频内容。无可靠时间的范围使用 null，不能伪装为零秒。

- 既有字幕时间与带词时间戳 ASR 仍可由 jsdiff / Myers 映射到原文；这一路径明确标记为时间戳辅助文字匹配。
- 有音频与原文时，通过独立声学适配器默认使用英文 WAV2VEC2 BASE ONNX int8 标准 CTC，不依赖 ASR 提供词时间。20 秒主块带左右各 1 秒上下文、全局检查点回溯，生产不使用 star/skip；模型 SHA256 校验、下载和取消见 FE-22。Echogarden 3.4.0 DTW 用于交叉检查以及依赖、下载或推理失败时的明确回退。公开工具运行在独立子进程，统一返回原文范围、毫秒时间、算法来源与待校对状态；耗时计算不阻塞 worker 心跳，超时和取消可终止子进程。未来更换 WhisperX 等引擎保留这一契约。
- 对齐策略不能修改 ParsedDocument 原文；删节、重复句和不同版本保留差异证据并进入校对。
- 解析与对齐可以分别调用、测试和缓存。缓存键包含原始内容哈希、音频哈希、文档版本、算法版本与参数。

**有时间字幕：**解析 SRT/VTT，检查时间范围、排序和重叠；字幕可以按完整句合并，但不得凭字符数量伪造更细的词级时间戳。

**有原文、无时间：**直接把真实音频与已有原文交给本地声学对齐器，产出每段时间与词级证据。未朗读的说话人标题可从声学输入排除，但保留原文和字符偏移；不按字数均分录音。DTW 给出候选时间，不证明文本与录音完全一致，输出仍需校对。

**只有音频：**先通过已配置 ASR 获取转写文字，再运行声学对齐，分别保存转写与定位结果，用户核对后形成正式文本。

**无 API 或服务无时间戳：**已有原文可以继续本地声学对齐；只有音频且没有 ASR 时需先补充文字。声学工具失败或无法确定的范围保持未定位，并提供共享时间轴手动切分，不静默退化为首句播放整段音频。

长片段超出服务限制时先分块；每块保存原媒体偏移，拼接时处理边界重叠，不丢失或重复词句。所有无法确定的位置都保持“待处理”，不估算成精确结果。

### 6.4 挖空

- 先分词并保留字符范围，缩写作为完整词处理。
- 原文答案只允许为一个连续范围；短语可以跨多个相邻词。
- 综合模式默认隐藏约 20% 的可用词；多词短语按隐藏词数计算比例，单个短语空仍是一个题目。
- 使用 `ClozeGeneratorPort.generate({text, options}) → {candidates, generator}`，本地 `RuleClozeGenerator` 和 `ModelClozeGenerator` 实现同一契约；worker 可注入替代实现。
- 本地候选使用 compromise 的词类、词形和短语分析，结合模式、功能词与有效历史错词；AI 使用现有 `TextProvider`，返回原文答案及其第几次完整出现（`answer`、从 1 起算的 `occurrence`），程序精确定位 UTF-16 范围。worker 随后对两种来源统一调用 `selectClozeCandidates`，模型输出不绕过选题策略。
- 统一选题策略至少保留 75% 的单词空；短语至多 3 词，短语空数不超过总空数的四分之一。仅允许 Compromise 识别的连续短语动词、完整命中 `preferredPhrases` 或历史 `weakTerms` 的短语；普通连续词不会为增加短语比例而合并。每个空不跨句、不重叠且相邻空之间至少留一个未挖词。
- 隐藏词总预算不超过 `ceil(sourceWordCount × targetHiddenWordRatio)`，并服从 `maxBlanks`。预算按被隐藏词数计，不按空的数量计；合格候选不足时可以低于目标，不以整句挖空凑数。
- 例如真实 317 词材料经当前统一选题策略重放为 59 个空（52 个单词空、7 个双词空），共隐藏 66 词，比例约 20.8%；该样本用于说明统计口径，不代表所有材料都能达到目标预算。
- 对所有生成器使用相同的 Zod、完整词边界和原文切片校验，拒绝不存在、重叠、越界、跨句、单词截段或答案不一致的范围；位置使用 UTF-16 半开区间。
- 短段落只生成适量空格，保留可理解的上下文；题量不足时提示人工调整，不为了凑比例挖空整句。程序记录空数、隐藏词数、原文词数和实际比例供校对。
- 保存生成模式、参数、模型标识和生成器版本；`stats` 记录 `blankCount`、`hiddenWordCount`、`sourceWordCount`、`actualHiddenWordRatio`；发布后的题目不随设置变动重新生成。
- 任务检查点冻结所用历史弱项；排除暂停、归档、作废记录和仅收藏的正确答案。模型无效结果不会落库，显式重试只重新请求无效段。
- `generate` 默认 `useAI:false, transcribe:false`，仅对已完成文稿校对的修订生成挖空草稿；已有原文的 `align` 使用本地声学对齐，只有缺少原文或明确需要转写时调用 ASR。已标记排除的段落不参与选题和统计。

### 6.5 草稿状态

材料和练习草稿使用 `draft → needs_review → ready`，可另行归档。

编辑器使用 WaveSurfer.js 7.12.12 的 Regions 与 Timeline 插件，为整份原文保留单个播放器与时间轴。每个有效原文范围对应稳定 segmentId 的字幕块，选择、拖动、缩放与秒数输入共享毫秒状态。切换原文只移动播放头，不销毁媒体；连续切句保留播放时钟，当前终点成为下一句默认起点。默认起点与显式输入分开，用户未改写的起点可随前句终点更新；结束时间不自动补为整条录音时长。

“当前句校对”和待定位修复视图共享选区：TimecodeInput 在失焦或 Enter 时把分秒 / 时分秒 / 原始秒数解析为毫秒，保留毫秒精度，非法输入显示错误并禁用相关识别 / 保存操作，Escape 恢复当前值。AI 重识别直接读取当前句的起止范围，不再保留独立秒数输入或暗中用下一句起点补结束时间。

时间轴区分“移动播放头”和“框选本句范围”。可访问的播放头滑块根据可视窗口计算拖动位置，拖动仅改变播放位置；框选复用 RegionsPlugin，已有字幕块仍可拖边界。已知但不完整的起点 / 终点用单独标记显示，选句时为起点预留可视边距。合并相邻句更新同一选区并删除下一句的独立字幕块，原挖空按偏移迁移。`Segment` 与 `NewSegmentInput` 的可选 `timingCleared` 区分主动清空定位与尚未设置时间；true 时两端必须为 null，前后端验证并在版本中保存，`resolveSegmentStarts` 不给这类句子重新推断起点。设置新范围会清除此标记，旧数据缺省保持原规则。

交互参考 [Aegisub 的音频定位工作流](https://aegisub.org/docs/latest/overview/)，以听取选区、调整起止、提交本句为连续操作，不要求用户在多个独立表单间换算时间。

Space 播放暂停、方括号标记边界、T 连切与 F5 试听仅在时间轴内生效，输入文字时不拦截快捷键。解码失败时原生 audio 仍共享媒体与相同切句状态。预览空格使用单一 CSS 边框，避免双下划线。

按练习版本打开编辑器时，使用该练习引用的 materialRevisionId 读取原文和全部片段；ASR 新建文字版本不改变旧练习的显示或答案位置。

对齐请求若携带 exerciseVersionId 与 exerciseExpectedVersion，先保存当前编辑，再在事务中创建定位版本并映射相应草稿的空格引用；字符范围、答案及来源保持不变，版本冲突拒绝覆盖。任务结果返回可直接校对的原文/练习版本链接，已发布练习不受影响。

出现定位失败、音文差异或空格验证问题时进入 `needs_review`。用户修正或从本次练习排除相关片段后，才允许预览并发布。即使自动检查通过，首版也要求一次明确的预览确认。

## 7. 云端接口与后台任务

### 7.1 Provider 接口

文字模型与转写各自配置 `baseURL`、`apiKey`、`model`，使用独立配置记录。

- `TextProvider.generateStructured()`：挖空候选、提交后语境词义、估计难度，以及基于历史证据的错词归纳候选。
- `SpeechProvider.transcribe()`：文字、可选片段或词时间戳、服务提供的用量信息。
- `DocumentOcrPort.extract()`：接收公网文档 URL 或单文件内容，返回 Markdown、纯文本和可序列化任务引用；首版 MinerU v4 provider 支持 URL 任务与签名文件上传两种提交路径。
- 服务适配器声明并验证时间戳、结构化输出等能力，业务逻辑不绑定提供商私有字段。
- 首版提供 OpenAI 兼容的文字生成与音频转写适配器；兼容性按实际响应验证。地址可填写 API 根路径或完整 chat/completions、audio/transcriptions 端点，不重复拼接操作路径；模型目录检测使用对应 API 根路径。
- 转写成功与词级时间定位分别报告。缺失词时间时，保存转写文字、可用时间数量与待校对状态；片段级时间不能伪装为词级时间，当前词级匹配器不自动采用粗粒度 ASR 片段范围。
- 官方 OpenAI 转写预设使用 `whisper-1`、`verbose_json` 和时间戳参数。第三方服务若不支持，仍可将转写文字交给独立声学对齐器，不将缺词时间等同于已完成对齐。[官方语音转写文档](https://developers.openai.com/api/docs/guides/speech-to-text)
- 文字模型由用户填写模型标识；未配置时使用规则挖空。设置页“测试生成”实际请求一份极短 JSON 并验证内容，不能仅凭模型列表可访问宣称生成能力正常。
- 兼容响应的 `usage` 可包含嵌套的推理/缓存统计；适配器保留顶层数值用量，嵌套元数据不影响正文解析。
- 模型输出不直接写入已发布练习，必须经过结构校验和原文验证。
- 错词总结任务使用证据 ID 校验输出，统计数字由数据库产生；模型建议不能覆盖用户确认标签。
- 外部原文只作为待分析数据；模型没有执行命令或调用任意工具的权限。

密钥保存到仓库外的本机私有配置文件，限制为当前系统用户可读写；不返回前端明文，不进入日志和普通备份。

### 7.2 Job 状态与恢复

持久化任务由 `packages/domain` 中的无存储 `Task` 状态机和 `TaskRecord` 契约描述，SQLite `JobQueue` 负责调度与租约。状态包括 `draft`、`queued`、`running`、`succeeded`、`failed`、`needs_review` 和 `cancelled`；状态事件与运行历史分开保存。

每次运行快照保留 runId、输入、状态、阶段、错误、开始/结束时间和生命周期累计序号。`attempts` 保留任务全生命周期累计运行次数，`runAttempt` 记录显式开始/重启/重试后的当前周期自动重试次数；旧记录缺少历史时会兼容读取。显式同参数重试保留检查点；参数修改后重启需匹配 `inputVersion`，清空输出和检查点，并使旧 runId 失效。自动退避重试沿用当前周期预算。停止会先撤销 runId，删除会使任务不可见并释放未处理的专用上传附件；已生成材料不随任务删除。

每个任务保存阶段检查点。材料加工包括获取资源、预处理、文字获取、匹配、挖空、校验；OCR 额外保存 URL/文件任务引用和已取得的 Markdown 结果，可在同一数据目录下 worker 重启后恢复轮询或复用结果。学习数据备份排除整个任务集合、OCR 签名上传 URL、检查点和待处理临时文件；需在原数据目录继续任务。已完成并入库的材料、媒体和原文随学习数据备份保存。

`TaskProgress` 把每个运行拆为有状态、开始/更新时间和细节的步骤。音频检测从 FFmpeg `out_time_ms` 报告扫描到的毫秒；ASR 按 120 秒块显示完成数；对齐展示文字校验、音频准备、静音分析、ASR 解析、时间戳匹配或声学阶段、按标点拆句和保存。Echogarden 阶段仅展示库实际报告的阶段/耗时，不把耗时伪装成百分比；只有带真实测量的适配器回调才填 `measuredProgress`。未暴露进度的外部 API 或算法保持“运行中”状态与当前阶段说明。

- worker 使用事务领取任务并更新租约；首版并发数为 1。
- 重启后恢复租约过期任务，复用已确认完成的阶段，不重复生成材料。
- 临时错误最多自动尝试 3 次，使用退避并遵循 Retry-After；无效凭据、能力不支持和输入错误直接停止。
- 云端请求结果不明时保存该状态，明确告知重试可能再次产生调用；不声称跨提供商能够保证只计费一次。
- 停止或删除会先撤销当前 runId，使迟到 worker 的检查点与任务更新失败；材料、媒体或练习写入前仍必须检查该执行权。
- OCR 本地任务停止会阻止后续本地轮询和材料创建；MinerU 远端任务是否停止不受本机保证，可能继续处理或计费。原数据目录会保存其 task reference；学习数据备份不包含任务与检查点，未处理的上传文件也不随包导出。
- 作答与复习请求不进入耗时加工队列，避免生成材料阻塞学习。
- 错词总结缓存绑定本次作答与历史归纳版本；用户修正标签后旧总结标记过期，不继续展示为当前结论。

界面显示处理阶段和音频时长。只有服务返回用量或用户配置了费率时才显示对应用量或估算费用，区分估算与实际数据。

## 8. HTTP 接口计划

所有业务接口位于 `/api/v1`。首版没有用户注册接口，由服务端为请求指定默认 Learner；客户端不能自行指定其他学习者。

| 接口 | 用途与核心输入输出 |
| --- | --- |
| `GET /materials` | 搜索和筛选材料，返回 `MaterialListItem.workflow` 制作步骤及校对/练习/时间状态 |
| `POST /materials/import` | multipart 音频、可选文字或字幕及元信息；返回 materialId、jobId |
| `GET /materials/:id` | 材料详情、媒体、文本版本及练习列表 |
| `GET /materials/:id/deletion-impact`、`DELETE /materials/:id` | 删除前查看影响；归档材料并停止活动任务，保留历史与媒体，重复删除幂等 |
| `GET/PUT /network-proxy`、`POST /network-proxy/test` | 脱敏读取、版本校验保存视频下载代理，测试已保存配置的 YouTube HTTPS 连通性 |
| `POST /materials/:id/revisions` | 新建或派生文字修订；返回 revisionId |
| `PATCH /revisions/:id` | 修改草稿文字和片段时间，带草稿版本号 |
| `GET /sources/:sourceId/candidates` | 从缓存读取候选条目 |
| `POST /sources/:sourceId/refresh` | 刷新精选来源，返回 jobId |
| `POST /sources/:sourceId/import` | 指定 sourceItemId 导入，返回 materialId、jobId |
| `POST /imports/preview` | 按 kind 读取网页正文或视频标题/字幕元信息，返回预览与警告；不创建材料或下载视频音轨 |
| `POST /imports/url` | 提交网页、音频或视频链接导入；可指定 title、language、ruleId 及独立 audioUrl/transcriptUrl，返回 jobId |
| `POST /imports/local`、`POST /imports/local/:id` | 创建本地解析任务或向草稿/已停止任务上传替换文件；文件类型使用共享白名单，附件以不透明引用保存在本机 |
| `POST /jobs` | 创建受校验的链接导入或精选来源刷新/导入草稿；本地文件任务使用专用 multipart 入口，不能直接指定内部文件引用 |
| `GET /parser-rules` | 列出内置和自定义网页 CSS 规则及启用状态 |
| `PUT/PATCH/DELETE /parser-rules/:id` | 创建或版本校验更新规则、切换启用状态；删除自定义项或恢复内置默认状态 |
| `GET /parser-rules/export`、`POST /parser-rules/import` | 导出或导入 schemaVersion 1 规则 JSON |
| `POST /imports/ocr` | multipart 上传一个受支持文档或指定公网 URL（二选一），可附 `parseMode: auto|ocr|vlm`，返回文档解析后台 jobId |
| `POST /materials/:id/generate` | 指定文本版本、挖空模式及比例、可选 useAI/transcribe，返回 jobId；默认纯本地挖空 |
| `GET /materials/:id/processing-options` | 读取当前或 `?revision=` 指定版本的材料处理选项；沿父版本继承，缺省兼容旧配置 |
| `POST /materials/:id/align` | 创建音频文字对齐任务；可附 `processingOptions: MaterialProcessingOptions`，结果修订记录本次切分策略 |
| `POST /materials/:id/process` | 建立本地 `process_text` 任务；可附 `processingOptions`，按本次规则清洗并细分已有材料，复用可用词时间，不调用模型或转写 |
| `POST /materials/:id/analyze-audio` | 创建/复用 `analyze_audio` 任务；可附 `processingOptions.audio`，使用本次 FFmpeg 静音参数检测该材料媒体，不变更原音频或文本时间 |
| `GET /media/:id/regions` | 读取按媒体 ID 持久化的静音、旁白和手工播放区间及版本 |
| `PUT /media/:id/regions` | 传 `expectedVersion` 与绝对毫秒 `regions` 保存播放策略；重叠版本返回 409，区间必须落在媒体时长内 |
| `POST /materials/:id/transcript` | 上传 SRT/VTT/TXT 或粘贴文字，为同一材料创建待校对文本版本并保留原媒体与旧版本 |
| `GET /text-processing`、`PUT /text-processing` | 读取或按 expectedVersion 保存开头文字清洗规则；规则声明式校验，版本冲突返回 409 |
| `POST /text-processing/preview` | 对文字和临时开头清洗规则做纯本地预览，返回正文、元数据与 warnings；句子/音频选项在材料任务中设置 |
| `GET /jobs/:id` | 阶段、进度、结果或错误信息 |
| `POST /jobs/:id/start` | 启动已校验的草稿 |
| `PUT /jobs/:id/input` | 按任务类型白名单更新用户参数，带 inputVersion 乐观并发检查 |
| `POST /jobs/:id/restart` | 使用原参数或已校验的新参数开始新周期，清空旧输出和检查点 |
| `POST /jobs/:id/stop` | 撤销执行权并阻止旧 worker 继续更新 |
| `POST /jobs/:id/retry` | 在检查点基础上重试 |
| `DELETE /jobs/:id` | 删除任务并清理仍关联的本地临时上传文件，不删除已生成材料 |
| `POST /jobs/:id/cancel` | 兼容旧客户端的停止别名 |
| `POST /exercises` | 从指定片段建立手工挖空草稿 |
| `PATCH /exercises/:id` | 修改未发布练习的空格、解释和答案变体 |
| `POST /exercises/:id/publish` | 校验并冻结练习版本 |
| `POST /sessions` | 指定 exerciseId 开始或恢复学习会话 |
| `GET /sessions/:id` | 恢复题目、输入草稿、位置和提交历史 |
| `PATCH /sessions/:id/draft` | 带版本号保存输入和当前位置 |
| `POST /sessions/:id/events` | 批量保存重播、变速和提交后回看等事件 |
| `POST /sessions/:id/attempts` | 提交 segmentId、answers、跳过状态、submissionId，返回错空数、标准答案与错误观察 ID |
| `GET /learning-items` | 查询词条、语境、历史关联及收藏 |
| `POST /learning-items` | 从已发布练习的目标空格主动收藏，复用学习项和复习卡 |
| `PATCH /learning-items/:id` | 修改收藏和暂停等状态 |
| `GET /errors` | 查询本次或历史错误，支持词条、形式、确认原因、时间及来源类型筛选 |
| `PATCH /errors/:id/analysis` | 确认或修正形式、原因和词条关系，带分析版本号；保留原始作答并更新归纳 |
| `DELETE /errors/:id` | 逻辑删除错误观察，排除历史归纳并在没有其他有效观察时暂停对应复习卡；Attempt 与判分不可修改 |
| `GET /error-groups` | 返回同词和同类问题的汇总、统计覆盖范围及改善证据 |
| `GET /error-groups/:id` | 展示该组的原句、音频、作答和复习时间线 |
| `POST /sessions/:id/error-summary` | 基于本轮与历史生成可选模型总结；按数据版本复用任务 |
| `POST /attempts/:id/invalidate` | 标记材料问题导致的无效记录并暂停关联卡片 |
| `GET /reviews/due` | 返回到期卡片，每批默认 20 张 |
| `POST /reviews/:cardId/attempts` | 提交卡片版本、答案、跳过状态及 submissionId；保存客观结果与错误观察，返回 reviewAttemptId 与建议等级，尚不推进调度 |
| `POST /reviews/:cardId/grade` | 提交 reviewAttemptId、卡片版本、等级、submissionId，原子推进调度 |
| `GET /stats` | 按时间范围返回错空数、提交空数和历史归纳；分类比例带适用机会数量 |
| `GET /media/:id` | 音频播放与范围请求 |
| `GET/PATCH /settings` | 获取或更新偏好与服务配置，读取时隐藏密钥 |
| `POST /providers/:kind/test` | 明确触发配置测试，返回能力和错误 |
| `POST /backups` | 创建完整备份，包含自定义文章解析规则和开头清洗配置；排除 provider 密钥、OCR 签名上传 URL 和外置精选来源 profile 文件，返回下载记录 |
| `POST /restores/validate` | 上传备份并验证格式、版本和完整性 |
| `POST /restores/:id/apply` | 在用户明确选择恢复后执行替换并保留恢复前快照 |

JSON 成功响应使用 `{ data, requestId }`；错误使用 `{ error: { code, message, details }, requestId }`。`details` 不包含密钥或完整提供商请求。耗时任务与新建解析草稿返回 HTTP 202，版本冲突及幂等冲突返回 HTTP 409。GET 任务记录会剥除上传文件引用与 OCR 签名 URL。

个人本机模式不做考试防作弊隔离；已校对答案可以保存在本地，但作答界面必须在提交前隐藏答案及所有线索。

## 9. 运行、备份与桌面演进

对应需求：G-01、G-02。

### 9.1 运行入口

- `pnpm dev`：启动开发界面、API 和 worker。
- `pnpm build`：类型检查与构建。
- `pnpm start`：生产方式启动本地服务和 worker，并托管构建后的 Web。
- `pnpm check`：执行类型与静态检查。
- `pnpm test`：执行领域及集成测试。
- `pnpm test:e2e`：执行浏览器流程测试。

上述命令已在根目录 package.json 提供；实际安装及启动步骤见 README.md。

服务默认绑定 `127.0.0.1`，校验 Host 与浏览器 Origin，Web 与 API 同源提供。提供本地服务与数据库健康状态；日志包含 requestId、jobId 和错误阶段，不记录密钥及完整学习原文。

### 9.2 备份与恢复

- 在 SQLite 事务中导出一致的逻辑 JSON 快照，不直接复制运行中的主数据库文件；完整包通过 JSZip 包含快照、音频和原始文档。
- 备份包包含版本清单、数据库快照、快照引用的媒体及哈希；媒体使用不可变文件便于一致打包。
- 开头文字清洗规则存于学习数据数据库，随完整备份导出并在恢复时一并还原；每次材料处理选项随任务历史保存，已生成修订保留切分策略；待执行任务和临时上传附件仍按任务数据边界排除。
- 学习数据备份不包含 `jobs`、`importAssets`、`localImports`、任务运行历史、临时上传附件或处理检查点；这些只在当前数据目录用于停止、重启和更换文件。已转换并挂接材料的音频、原文与解析规则仍包含在备份中。
- API 密钥及其他本机秘密配置排除出普通备份。
- 恢复前校验数据格式版本、媒体校验和与解压路径，拒绝不支持的新版本。
- 执行恢复时暂停 worker 和写操作，自动保存恢复前快照；失败时回滚。
- 首版按完整个人数据集恢复，不合并两套学习历史。
- 词汇 CSV 导出作为后续便利功能，不替代完整备份。

### 9.3 后续复用

桌面版使用 Electron 复用 Web 与 Node.js 领域逻辑，由桌面主进程管理本地服务和数据目录。FFmpeg 和 SQLite 原生依赖按目标平台打包验证。[Electron 文档](https://www.electronjs.org/docs/latest)

多人版再增加账号、授权、独立学习记录访问、云端媒体存储和同步。当前的 learnerId 与模块边界用于降低迁移成本，不代表已经具备多用户安全隔离。

## 10. 实施顺序

| 阶段 | 技术工作 | 交付门槛 |
| --- | --- | --- |
| P0 | 验证三类样本、两个来源的资源获取方式、带时间戳 ASR；制作最小键盘播放原型 | 明确可用素材、定位质量和来源限制，不以搜索结果代替资源验证 |
| P1 | 工作区、存储端口、通用文字解析器、媒体服务、手工材料编辑、听写与保存 | 六种格式契约和无 API 的完整听写流程通过 |
| P2 | 错误观察、形式规则、原因确认、同词和同类历史归纳、卡片去重、FSRS | 无 API 归纳可用，历史证据、错空计数和调度一致，可选模型总结不阻塞学习 |
| P3 | 持久化 worker、来源适配器、Provider、独立音文对齐器、挖空、校对发布 | 两个真实来源共用解析与对齐端口，异常材料进入校对 |
| P4 | 生产启动、断网与恢复、备份恢复、端到端测试及运行文档 | 需求验收 A-01 至 A-22 全部完成 |

每阶段先完成可演示的纵向流程，再扩展同类能力。P0 的发现记录在实际实施文档中，未验证能力不得提前标注完成。

## 11. 测试与验收映射

### 11.1 领域与集成测试

- 判分：基础规范化后按空计数，空白和跳过计错，短语多个差异或多个标签只计一个错空。
- 幂等：重复 submissionId、不一致载荷、并发首次提交、同轮复习重复评级、过期卡片版本、重复创建学习项。
- 调度：新卡、Again/Hard/Good/Easy、逾期、暂停、跨时区显示和事务回滚。
- 统计：首次提交与订正、空白、跳过、未完成题目、材料勘误排除及多标签去重。
- 归纳：复数与动词词尾区分、拼写候选、合法近形词歧义、空白原因待确认、同词词形关系及跨词类型分组。
- 历史：新语境与重复练习分开、后续独立答对证据、类型机会分母、原因修正后的重算和过期模型总结。
- 无 API：规则分析、用户原因确认、历史检索和模板摘要能独立完成。
- 材料：SRT/VTT、缺失时间戳、句子不匹配、截取偏移、重叠空格和错误 AI 输出。
- 音频区间：真实 FFmpeg 合成 tone/silence 检测、完整/首尾静音、内缩边界、太短候选、时间范围校验、并发版本冲突、媒体哈希不变和 `audioRegions` 备份恢复。
- 进度：阶段单调推进、实际 FFmpeg 扫描时长、ASR 分块计数与取消；未知进度不得显示伪百分比。浏览器验证旁白/静音策略的保存与重载、连续单元跳过、策略关闭及完整原音频回听。
- 视频字幕：`ai-en`/地区变体归一化、人工字幕优先、弹幕过滤、登录要求与语言缺失诊断、没有字幕内容时不推断静音。
- 任务：worker 重启、阶段复用、凭据失败、限流、取消和调用结果不明。
- 存储：数据库迁移、媒体引用保护、旧练习不可变和备份恢复。

### 11.2 浏览器与真实来源验收

| 用例 | 对应需求验收 |
| --- | --- |
| 无密钥导入、手工选段挖空、键盘完成听写 | A-01、A-02 |
| 保存后刷新、关闭服务后重新启动，恢复草稿与已提交结果 | A-03 |
| 检查作答无提示，提交固定答案、错误、空白和短语差异后核对错空数与订正记录 | A-04、A-05 |
| 重复点击、重试提交、同语境再次练习 | A-06 |
| 模拟时间推进，完成到期与逾期复习 | A-07 |
| ELLLO 和 British Council 各一条真实资源导入并练习 | A-08 |
| 人工听查对话、口播、故事；注入错误原文检查校对分支 | A-09 |
| 检查所有挖空原文范围并在编辑器修订发布 | A-10 |
| 网络断开、无效凭据、限流、无时间戳、杀停 worker 后恢复 | A-11 |
| 发布新版本，重新打开旧学习记录 | A-12 |
| 在独立数据目录恢复备份，核对媒体哈希、记录与复习状态 | A-13 |
| 对名词复数、动词词尾、字母换位和空白做形式归纳，确认未知原因不被自动断言 | A-14 |
| 准备两轮不同材料的同词与同类错误，检查关联、证据时间线和去重 | A-15 |
| 修改原因、纠正分类、标记材料记录无效，检查归纳及总结缓存更新 | A-16 |
| 添加后续独立答对、订正和复习记录，检查改善证据与分母；关闭 API 后重复归纳流程 | A-17 |
| 对 TXT、SRT、VTT、HTML、PDF、EPUB 使用统一契约样本，检查章节、来源位置、无正文和损坏输入 | A-18 |
| 对齐相同、删节、额外口播、重复句、无时间戳与带截取偏移的材料 | A-19 |
| 替换解析和对齐适配器运行同一组固定样本，检查下游不引用格式私有对象 | A-20 |
| 检查依赖边界、锁定版本和公开工具出处，确认未重复实现已有通用算法 | A-21 |
| 导入正文结构不完整的网页，预览 Readability 结果后用 CSS 规则修订；验证版本冲突、启停/复制/恢复和 JSON 往返 | A-27 |
| 分别导入网页、直链音频和支持的视频；字幕缺失时保留只有音频的待处理状态，并在外网受限时核对可见错误 | A-28 |
| 对合成音频设置旁白 skip，保存刷新后连续单元自动跳过；关闭策略继续播放，完整原音频保持原始内容 | A-35 |
| 检查进度步骤、ASR 块计数、FFmpeg 实际音频扫描秒数和不确定声学阶段 | A-36 |
| 模拟 MinerU URL、签名文件上传、轮询、ZIP Markdown、凭据失败、重启恢复和取消；真实 OCR 服务需单独记录凭据与网络验证 | A-29 |

真实服务测试使用明确的小样本并记录模型和输入版本；日常自动测试使用固定样本或模拟服务，避免依赖付费网络调用。

浏览器优先验证当前稳定 Chromium，再检查 Firefox 的播放、输入和循环行为。音频边界质量需要人工试听，与自动化结果分别记录。

## 12. 技术参考与实施状态

- [React TypeScript 文档](https://react.dev/learn/typescript)
- [Vite 文档](https://vite.dev/guide/)
- [Fastify 文档](https://fastify.dev/docs/latest/)
- [FSRS TypeScript 实现](https://github.com/open-spaced-repetition/ts-fsrs)
- [OpenAI 语音转写与时间戳](https://developers.openai.com/api/docs/guides/speech-to-text)
- [Electron 文档](https://www.electronjs.org/docs/latest)
- [jsdiff：Myers 文本差异算法实现](https://github.com/kpdecker/jsdiff)
- [compromise：英文自然语言处理](https://github.com/spencermountain/compromise)
- [subtitle：字幕解析工具](https://github.com/gsantiago/subtitle.js)
- [PDF.js](https://github.com/mozilla/pdf.js)
- [Mozilla Readability](https://github.com/mozilla/readability) 与 [jsdom](https://github.com/jsdom/jsdom)
- [Cheerio CSS 选择器文档](https://cheerio.js.org/docs/basics/selecting/)
- [yt-dlp 2026.08.19](https://github.com/yt-dlp/yt-dlp/releases/tag/2026.08.19) 与 [FFmpeg 文档](https://www.ffmpeg.org/documentation.html)
- [FFmpeg silencedetect 滤镜](https://ffmpeg.org/ffmpeg-filters.html#silencedetect)
- [沉浸式翻译：Bilibili 内置字幕说明](https://immersivetranslate.com/zh-Hans/docs/faq/) 与 [字幕文件导入/导出](https://immersivetranslate.com/docs/features/subtitles/)
- [MinerU 官方 API 文档](https://mineru.net/doc/docs/index_en/)
- [WhisperX：可选声学对齐扩展参考](https://github.com/m-bain/whisperX)

数据库、接口、来源适配器、模型适配器、运行命令与自动化测试已建立。当前 provider 的真实文字调用、三类实际录音的人工听查和跨浏览器验收须分别记录证据；最新结果见 [实施与验证记录](IMPLEMENTATION_STATUS.md)。


## 13. 书架、完整单元听写与每日计划

`packages/contracts/src/library.ts` 定义与框架和数据库无关的 `LibraryApplicationPort`。书架、平面树目录、计划设置和每日任务放入可选 `AppState.library`；旧快照缺少字段时按空书架读取，首次写入初始化，保持旧备份兼容。

- `Bookshelf` 区分 book/program/collection，`ShelfEntry` 区分 section/unit。单元固定已发布的 materialRevisionId 和可选 exerciseVersionId；父节点仅允许同书架 section，移动检查循环，变更携带 expectedVersion。
- 完整 `ExerciseVersion` 是学习单元，`Segment` 用于文字组织和音频重听。`submitUnit` 在一次 UnitOfWork 事务内提交全部剩余句子、保存错词观察；错误整体回滚，submissionId 幂等，版本检查防止并发覆盖。旧 submitAttempt 接口保留兼容。
- 界面显示完整单元所有输入，共享一个播放器，提供连续播放、完整原音频与逐句区间重听。Enter 只移动焦点，全单元提交后才揭晓；旧流程的部分提交不被覆盖。
- `PracticeBlank.wordCount` 来自共享 countWords（Intl.Segmenter）；缩写按词计，标点不计词。N 段下划线共用一个 input，不返回字母数，也不增加判分项。
- 订正继续用现有 compromise、词形分析、词级差异与拼写距离。界面展示 ErrorDetail，人工更正通过 correctAttempt.analysisUpdates 与订正文本在同一事务中保存，仍生成版本化分析记录；Attempt 与 AttemptCorrection 独立保存。
- 计划以 learnerId 和 learner.timeZone 对应本地日期唯一。首次读取当日计划时，在写入事务内检查并生成。工作量默认每天最多 10 张复习卡、2 个听写单元，时间目标为 20 分钟。候选包括 FSRS 到期卡和已发布的未完成单元。限定合集时使用该范围，未限定时也纳入独立材料。按 cardId/exerciseVersionId 去重，完整单元不拆分。
- 单元估算：音频区间总时长乘 3 加每空 8 秒，向上取整分钟、至少 1 分钟；每张复习卡暂按 1 分钟。估算不代表实际耗时预测。
- 任务保存内容引用与卡片版本，从实际 Session / ReviewEvent 推导完成。学习量设置变更后，刷新计划只重新安排未开始的任务。开始计划听写在写入事务内检查任务并复用已有会话。删除书架不删历史，失效引用标记 unavailable。
- 计划与偏好使用 `/daily-plan/settings`、`/daily-plan/today` 及 `/daily-plan/today/tasks/:taskId/start`。`/reviews/due?cards=...` 在分页前筛选计划指定的卡片。
- `/study-calendar/month` 与 `/study-calendar/day` 读取 SQLite 同一事务快照，按所请求时区归并提交、复习和错误，保留计划的安排日期和实际完成日期。日历汇总按该日提交的空格计算正确率。
- `/settings/shortcuts` 保存用户覆盖项，并随 SQLite 备份还原。校对、挖空、听写、复习、音频与全局动作按作用范围查找冲突。输入法组合和普通打字保留原行为，Tab 仅能分配给听写空格导航。

A-23–A-26 验证覆盖目录循环与并发、旧快照、发布限制、预算/时区/去重、实际完成与重新安排、整单元事务回滚和幂等、多词下划线与集中订正。

### 时间编辑历史与挖空前置校验

时间轴使用 WaveSurfer 的 region-created / region-updated 完整手势事件提交一次时间修改。编辑页记录原始 startMs、endMs、timingCleared 的前后值；撤销仅恢复时间字段，不覆盖后来修改的文字与挖空。加载、保存新修订或合并句子时建立新的时间编辑基线，避免使用已替换的句子 ID；新修改清空重做栈。输入框内的系统撤销不被全局快捷键接管。

共享 clozeReadinessIssues 校验媒体、有效正文、起止时间、音频边界、已确认定位及正文句序的非重叠关系，允许静音间隔，排除元数据和明确排除的片段。编辑页、挖空弹窗、生成入口和执行器复用规则；内部修订映射仍可保留旧挖空引用，以便先修复文稿再继续制作。原有答案全部失效时，旧练习保留在旧修订上，新文稿可独立保存，不再强迫用户在校对完成前重新挖空。

当前播放头通过 onPositionChange 更新 ref，时间输入旁的动作读取毫秒值并走相同时间修改历史；播放高频事件不触发整页重渲染。范围导航条使用实际可见窗口表示选区，平移调用 setScrollTime，缩放复用 zoom；与句子选区和播放头状态分开。关闭 WaveSurfer 自带 autoScroll / autoCenter 并设置 hideScrollbar，由媒体 timeupdate 在播放头接近窗口边缘时平移视窗；使用当前范围 ref 保持自定义缩放，拖动导航期间暂停自动移动。跟随状态独立于显示范围，可显式关闭，调整导航不再永久关闭跟随。

### 三阶段入口与职责边界（2026-10-05）

`clozeReadinessIssues` 校验音文数据；`clozeStageIssues` 在其上要求所引用修订 `status=ready`，代表用户已明确提交“完成校对”。普通保存不改变完成状态，时间戳完整的导入也不自动解锁。第一阶段修改文本、区间或排除范围后，当前确认失效。材料库进度、详情路由、编辑路由、挖空弹窗、生成及练习接口使用相同判定。编辑器先计算有效阶段再渲染，非法 step=cloze 会替换为 step=transcript，未完成的第二阶段不挂载操作界面。

`transcriptReviewSummary` 将共享校验结果按句归纳：blockingIssues 仅包含媒体 / 正文 / 时间结构问题，invalid 与 pending 互斥，pending 表示有效但待试听确认的候选。完成按钮、进度摘要和校对队列使用同一批结构问题；逐句确认也校验空文稿与重叠，不能只检查单句端点。所有结构问题消除后，显式完成动作负责最终确认。

第一阶段保留 `AudioAlignmentEditor`、ASR、解析、原文和时间编辑。第二阶段通过独立 `ClozeSourcePanel` 只读显示已确认的原文，使用单一播放器按句试听和跟随播放选句；文稿编辑显式返回第一阶段。第二阶段仅保存、预览和微调挖空，不直接发布学习材料。第三阶段要求有效文稿和已有方案，复用生成学习材料入口；历史版本的入口使用该版本自己的确认状态。

创建、修改和发布挖空以及 worker 生成都检查阶段前提。`POST /exercises/:id/rebase` 仅在文稿修订期间迁移原有答案及变体：校验为旧空格的子多重集，并保留版本冲突校验，不能新增答案。已发布方案先 fork 再迁移到待校对修订；普通 PATCH 用于第二阶段已确认文稿上的挖空编辑。历史发布方案不改写。`/generate` 不再组合转写和挖空，转写走第一阶段 `/align`。

### FE-01–FE-03：视频字幕、译文与离线讲义（2026-10-13）

共享 `authoring.ts` 定义画面/字幕 OCR、讲义导出和修订译文契约。`authoring-routes.ts` 注册入口，worker 注册 `video_fetch`、`subtitle_ocr`、`translate_segments`、`library_export`；任务沿用执行租约、进度、停止、重试和删除机制，所有最终写入均再次检查执行权。导出 plan 不写数据库，模型调用仅由显式 OCR/翻译/导出选项触发。

译文在 AppState 的可选 translations 数组中，以 `(revisionId,segmentId)` 保存 text/source/version/updatedAt。领域函数 saveTranslation 处理并发版本，inheritTranslations 在新增修订和更新草稿替换 segmentId 时按文字完全相同及出现次序迁移，正文改变即不继承。翻译任务读取前后两句上下文，模型结果写回时重新检查版本，避免覆盖人工改动；字幕及导出共用此层。备份校验译文引用并兼容旧快照。

视频缓存位于数据目录 `media/video-cache/<material-hash>`，元信息在 records.videoSources，不进入学习备份。原媒体时长与画面差超过 1000 ms 时拒绝；URL 下载复用 yt-dlp 站点适配、代理、公网验证及 256 MB 限制，只选择 ≤720p 直接视频流。FFmpeg 提供 JPEG 取帧与缓存。`SubtitleOcrEngine` 默认使用 `ApiSubtitleOcrEngine`，复用 `text` provider 的地址、密钥、视觉模型，按 Chat Completions 的图片输入/JSON 输出调用。端口支持可选 `recognizeBatch`，单批最多 8 张裁剪图；SHA-256 精确去重只复用像素完全相同的画面，每个采样时间仍保留。严格校验返回的画面编号数量、唯一性与范围，按编号恢复顺序，禁止漏帧后错配时间；模型没有可靠识别概率，confidence 返回 null。预览与 worker 默认走 API；Web 对话框可显式传入 `engine: local_english | local_bilingual` 选择已安装的 RapidOCR 本地适配器。选择 API 时不加载本地模型，也不在失败时自动回退；本地引擎不调用付费视觉 API。切换引擎取消旧预览并清空结果，本地环境缺失时展示服务端安装命令。整段处理保存每批文字检查点，不永久缓存所有裁剪帧；规范化文本和公开 Levenshtein 距离合并相邻字幕，短词不使用单字符模糊合并。完整句子调用现有 splitClauseRanges，条内推算时间、低置信度或声学对齐失败标记 needs_review，生成修订不自动发布。

本地双语清洗从可靠配对学习英中行的相对位置；至少20个取样帧且布局稳定时，学习二维字幕中心及字号分布，用于中文漏检帧的保守背景排除。无法学习稳定布局时保留既有清洗路径；反向英中布局、分行碎片和短口播需回归保护。原始帧与清洗原因保留，几何规则不能保证剥离同一行上的贴字，结果仍需人工校对后才能制作挖空。

导出创建时固定已发布数据快照到 records.exports，规划支持单元、目录层级和原片段时长分组。rootEntryId 明确层级的起算根，缺省兼容旧调用但无法消除相同 entryIds 的范围歧义。文档通过 OOXML/JSZip 生成 DOCX，python-docx + ReportLab 转为 PDF；FFmpeg 对句子区间切割、atempo 变速、重复及添加静音后生成 MP3。ZIP 文件和导出记录不进入学习备份，翻译补全结果进入正式译文层。下载接口用 RFC 5987 文件名，删除导出先撤销任务执行权再清理文件。

本地工具安装和验证命令见 README；公开算法/工具参考：[RapidOCR](https://github.com/RapidAI/RapidOCR)、[python-docx 文档模型](https://python-docx.readthedocs.io/en/latest/api/document.html)、[ReportLab Platypus](https://docs.reportlab.com/reportlab/userguide/ch5_platypus/)。


### 字幕视觉 API（2026-10-16）

结构化请求新增可选 `images: {dataUrl:string}[]`，纯文本请求保持原有字符串输入。字幕请求使用 `json_object` 兼容模式，要求逐图提取英文字幕、保留词间空格和撇号、排除背景正文；中文只作为独立字幕行，不翻译或补写英文。提示词不能保证模型识别准确，仍保留用户校对。API 文字不自动套用本地 OCR 拆词修复，后续词典检查仅给候选。

每批请求超时 120 秒，任务停止通过 AbortSignal 取消请求及后续本地写入；不保证远端已停止计算。HTTP 失败、格式错误保留任务错误，用户可显式重试；已完成批次保留检查点。检查点键加入模型及服务地址身份摘要，避免切换模型后复用旧 OCR 结果；不包含密钥或图片。默认没有自动重试计费请求。生产设置复用文字模型配置，无新的密钥存储或前端契约字段。字幕显示时间与本地声学校准仍为两个显式选项。
