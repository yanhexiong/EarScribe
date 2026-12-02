# 可替换技术栈的实现契约

本文件描述已采用的抽象边界。需求与验收仍以 [PLAN.md](PLAN.md) 为准；技术路线见 [TECHNICAL_DESIGN.md](TECHNICAL_DESIGN.md)。

## 分层与依赖方向

```text
Web / HTTP / 后台 worker
        ↓
ListeningApplicationPort + 加工用例
        ↓
业务规则 + 标准数据契约
        ↑
UnitOfWork / Clock / IdGenerator / SchedulerPort / LinguisticAnalyzerPort
WebPageParserPort / TextParserPort / AudioTextAlignerPort / ClozeGeneratorPort / SourceAdapter / TextProvider / SpeechProvider
        ↑
SQLite / FSRS / 公开 NLP 工具 / 格式解析库 / 云端服务
```

领域核心不引用 React、Fastify、文件系统或 SQLite。依赖由 `packages/runtime` 组合；Web 通过 `ListeningApi` 消费 HTTP。文字解析与音文对齐分别调用，各自可缓存、校对和替换。

## 必须保持一致的行为

- 每个已提交的错误、空白或跳过空格计一个错误。短语中的多个错误、同一记录的多个标签不额外加分或扣分。
- 练习接口提交前只返回遮蔽后的文字、空格 ID 与隐藏词数 wordCount，不暴露答案、字母数、首字母或词义。
- 首次提交不可覆盖，订正追加记录；重复请求使用相同 submissionId 返回已保存结果，不重复记错或推进复习。
- 系统建议的错误形式和用户确认的学习原因分别保存。未作答不能自动归为不认识。
- 历史分组可关联词形与跨词类型，但每条结论必须返回证据记录；独立答对、重复练习、订正和复习分别统计。
- 删除单条错误观察只让它退出归纳与复习，不删除首次 Attempt，也不能重算或改写原始判分；仅当同一学习项没有其他有效观察时暂停其复习卡。
- 发布后的题目、文字和音频引用不可变。编辑产生新版本，旧记录继续可回放。
- UnitOfWork 内操作要么全部成功，要么全部回滚；跨进程写入由适配器串行化。
- 复习评级和客观判分分离，评级不能改写原始对错。

## 可跨语言传递的数据约定

- ID 为不透明字符串，时间为 UTC ISO 8601；界面再按用户时区显示。
- 音频时间为整数毫秒，引用原始音频；切片结果必须加回偏移。
- 复习中的逗号/分号 cue 时间仅来自与完整原文起止词匹配的实际对齐词时间戳；单 cue 可使用原片段真实时间，缺少边界证据时返回 null/unavailable，不按文字长度插值。
- 文字范围为 UTF-16 半开区间 `[startOffset, endOffset)`，以指定文本版本为基准。Python、Rust 等实现需显式换算，不能直接使用码点索引代替。
- 未知时间使用 null，不能使用 0 伪装成已对齐。规范化文字与原始文件定位分开记录。
- JSON 契约带 schemaVersion。升级格式需要迁移和兼容性测试，不能静默改变旧记录含义。
- 判分规范化遵循 NFC、大小写和空白处理规则；不做词形还原后判对。

## 更换实现的操作顺序

1. 保持应用端口的输入、输出和错误语义；新框架只承担路由、生命周期与展示。
2. 为新数据库实现 UnitOfWork 的快照读取、原子提交和回滚，验证重复请求及并发冲突。
3. 为新解析库返回相同 ParsedDocument；为新对齐算法返回同一 AudioTextAlignmentResult。
4. 运行固定判分与错误归纳样本、六格式解析样本、音文差异样本，以及完整 HTTP 和浏览器流程。
5. 将库版本、词典版本和运行时分句行为记录在交付信息中；算法输出变化须作为明确变更审阅。

SQLite 适配器当前使用事务化 JSON 应用快照与独立基础设施记录。这个选择适合单用户本机场景；迁移到关系表或服务端数据库时，保持 UnitOfWork 和业务契约，不让表结构反向影响规则。

## 公开实现与自有代码的分工

| 能力               | 公开实现                                                                                                                                                | 自有部分                                |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| 网页文章           | [Mozilla Readability](https://github.com/mozilla/readability) 0.6.0、[jsdom](https://github.com/jsdom/jsdom) 30.1.1、[Cheerio](https://cheerio.js.org/) | 响应正文提取、声明式 CSS 规则与统一输出 |
| 字幕 / PDF / EPUB  | subtitle、PDF.js、JSZip                                                                                                                                 | 统一格式注册、结构和来源位置转换        |
| 英文分句与词类词形 | Intl.Segmenter、compromise                                                                                                                              | 文档结构、词条关系校验                  |
| 文本差异与拼写证据 | jsdiff（Myers 算法）、fastest-levenshtein、nspell、dictionary-en                                                                                        | 错误形式分类、保守归因、历史统计        |
| 间隔复习           | ts-fsrs                                                                                                                                                 | 状态序列化、作答与评级流程              |
| 音频处理           | FFmpeg / ffprobe                                                                                                                                        | 文件管理、片段选择和偏移转换            |
| 视频音轨与字幕     | [yt-dlp 2026.08.19](https://github.com/yt-dlp/yt-dlp/releases/tag/2026.08.19)、FFmpeg                                                                   | 支持主机识别、音轨转换与字幕待校对      |
| 文档 OCR           | [MinerU v4 API](https://mineru.net/doc/docs/index_en/)                                                                                                  | OCR 请求适配、任务引用、检查点恢复      |
| 波形与手动选区     | WaveSurfer.js / Regions / Timeline                                                                                                                      | 共享时钟、字幕块与连续切句              |
| 音文定位           | Echogarden DTW；ASR 词时间 + jsdiff；已有字幕                                                                                                           | 证据映射、未匹配范围和人工校对          |

时间戳辅助的文字匹配与声学强制对齐分开标记。Echogarden 使用合成参考语音与原始音频的 DTW 映射计算候选时间；替换为 WhisperX 等引擎时保留原文范围、毫秒位置和不确定性，不通过假造相同置信度掩盖引擎差异。

音频编辑组件接收一个媒体地址、字幕块列表、活动块 ID 和范围回调，不向业务层暴露 WaveSurfer 对象。替换播放器须保留共享媒体时钟、多块拖选/边界调整、定位后试听和连续切句；普通选择定位到当前句，连切保留播放状态。默认起点由独立纯函数计算：已有显式值优先，否则使用紧邻前句终点，首句可从零开始；没有音频、前句终点未知或默认范围无效时不补值，结束时间始终需要证据或用户操作。波形解码失败时原生播放器保持相同状态与行为。

## 网页规则与媒体提取

网站结构配置与网页引擎分离。精选课程来源的 `ConfiguredSourceAdapter` 组合安全下载、`WebPageParserPort` 和来源 profile，内置 ELLLO / British Council 使用同一个实现。`source-rules.json` 可覆盖或增加完整 profile，运行时重新读取；规则包含 schemaVersion、revision、CSS 选择器、字段变换、资源允许范围与排除区域。增加符合现有资源类型的网站不需要新增专用 parser 或界面分支。

普通链接导入是另一条路径：网页文章默认由 Readability 从已取得的响应 HTML 提取；用户可选 `parser-rules.json` 内的 Cheerio CSS 规则。该文件支持内置规则启停/复制/恢复、自定义规则增改删和带版本冲突检查的编辑、JSON 导入导出，并包含在完整数据备份中。它不执行用户脚本或加载社区插件；精选来源 profile 文件仍单独维护，不等同于文章规则库。Readability、jsdom 与 Cheerio 均不会把浏览器端 JavaScript 渲染作为已支持能力，因此 SPA 页面正文可能不存在于响应 HTML。

HTML 正文支持多个非嵌套根、根本身为段落、BR 换行及排除节点；换引擎时不得丢失这类正文或混入测验。资源提取返回 direct / extractor 类型，嵌入式媒体通过 yt-dlp 适配器解析，保持文字解析器不依赖播放器私有协议。详见 [规则配置与测试](SOURCE_RULES.md)。

视频链接只对工具和平台当前能访问的公开视频尝试处理：yt-dlp 可返回音轨以及请求语言下可用的人工/自动字幕，应用接受 VTT/SRT 并用 FFmpeg 整理音频。字幕缺失时要保留“仅音频/后续转写”状态；平台策略、地域、字幕配置和本机网络均可阻止下载。取消本地轮询不能保证已经提交的远端工作停止。

文档 OCR 通过独立 `DocumentOcrPort` 接入 MinerU v4：公网 URL 使用 URL 任务接口，本地文件走签名 URL 后上传，再轮询解析状态并获取 ZIP/Markdown。任务与上传阶段检查点只保存在当前本机数据目录，worker 可在同目录重启后续跑；学习数据备份不包含 `jobs`、运行历史、OCR 检查点、签名上传 URL、待处理附件或本地解析临时资产。只有已经生成并保存为材料的文字、媒体、材料版本及网页解析规则随学习数据备份恢复。OCR 结果经通用文本解析后仍是待校对草稿；没有真实 provider key 的环境不能据模拟接口宣称 OCR 已线上验证。OCR URL/file 协议、格式和当前验证边界见 [实施记录](IMPLEMENTATION_STATUS.md)。

## Task 生命周期与本地文件

`Task` 是无存储的状态机，`TaskRecord`、`TaskRunRecord` 和事件记录是跨数据库与框架的 JSON 契约。状态包括 `draft`、`queued`、`running`、`succeeded`、`failed`、`needs_review`、`cancelled`。每次运行保存输入快照、状态、错误、阶段和时间；`attempts` 是生命周期累计启动次数，`runAttempt` 是当前显式开始/重启/重试周期的自动重试次数。存储适配器需要为旧记录的缺失字段提供默认值。

同参数重试保留有效检查点；输入修改受 `inputVersion` 冲突保护并将任务变为 draft；带参数 restart 创建新周期、清理旧输出与检查点并使旧 runId 失效；stop 与 delete 立即阻断旧 run 的续写。任务删除只释放未完成处理的专用上传附件，不能级联删除已创建材料、媒体、学习历史或发布版本。

本地音频、视频、字幕、文档扩展名与大小限制由共享 `localImportPolicy` 契约提供：音频 MP3/M4A/WAV/OGG/FLAC/AAC/OPUS，视频 MP4/WEBM/MOV/MKV/AVI，字幕 SRT/VTT，文档 TXT/HTML/HTM/PDF/EPUB；音视频上限 256 MB，字幕/文档 50 MB，粘贴正文 2 Mi 字符。文件引用为服务器生成的不透明 ID，不能作为路径字段由用户通用编辑。任务与待处理附件不在学习数据备份范围内。

## 自动挖空契约

`ClozeGeneratorPort` 接收原文与模式、隐藏词比例、优先/排除词等选项，返回候选列表和生成器标识。每个候选包含原文 UTF-16 起止位置、准确答案、隐藏词数与来源。规则与模型适配器共用这份契约；替换 NLP 或模型服务时，worker、题目保存、判分和界面无需依赖新工具的内部结构。

所有适配器必须通过完整词边界、原文切片、非重叠及词数校验。题量统计区分空数与隐藏词数：三词短语为一空，但占三个隐藏词。自动挖空不能隐式触发语音服务，不能伪造未知时间；缺少音频或定位时保留可编辑草稿。规则实现测试见 `packages/materials/src/cloze.test.ts`，跨端口与持久化行为见 `apps/worker/src/runner.test.ts`。

worker 将规则或模型生成器的候选统一送入 `selectClozeCandidates`：至少 75% 的空为单词；短语最多 3 词、短语空数不超过总空数的四分之一；目标预算为 `ceil(sourceWordCount × targetHiddenWordRatio)` 个隐藏词，仍服从 `maxBlanks`。候选只保留识别到的连续短语动词或完整匹配的优先短语/有效历史弱项；不跨句、不重复目标，任意两个空之间留至少一个未挖词。未达到目标比例时允许少挖，不以普通相邻词或整句短语补足。

模型选词协议与公共挖空契约分离：`model-cloze-v2` 请求答案及第几次完整出现，由程序把精确文本映射为公共 UTF-16 范围。重复表达、Unicode、缩写与重叠仍受统一校验；无法精确定位时拒绝，不能通过模糊改写修复。后台检查点带协议版本，避免把旧偏移协议结果当作新格式复用。

## 书架与单元学习契约

LibraryApplicationPort 管理目录、已发布版本引用和每日任务，不依赖 React、Fastify 或 SQLite。替换技术栈须保留：层级无环、版本冲突检查、用户本地日期、到期复习顺序、完整单元不可拆、生成幂等、重新安排保留进度、实际作答才完成。旧快照缺少 library 字段仍可读取。

ListeningApplicationPort.submitUnit 一次事务提交所有剩余句子，失败整体回滚。错误分类和订正保留原始证据与分析修订；wordCount 只决定视觉空位，不增加判分项。按句重听不能改变全单元提交的粒度。
